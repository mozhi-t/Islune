//! Deterministic, bounded row expressions shared by upgrades and authenticated history.
//! The input and output are values, never SQL or fragments of SQL.
use super::{CoreResult, invalid};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(super) enum Expression {
    Literal {
        value: Value,
    },
    Column {
        column: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cast: Option<String>,
    },
    Coalesce {
        columns: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        fallback: Option<Value>,
    },
    Concat {
        columns: Vec<String>,
        #[serde(default)]
        separator: String,
    },
    Split {
        column: String,
        separator: String,
        index: u16,
    },
}

// A preflight on an empty table must reject the same incompatible operation
// as an upgrade containing rows. Actual values are still checked on every write.
#[derive(Clone, Copy)]
pub(super) struct Field<'a> {
    pub kind: &'a str,
    pub required: bool,
    pub assigned: bool,
}

impl<'a> Field<'a> {
    fn generated(kind: &'a str, required: bool) -> Self {
        Self {
            kind,
            required,
            assigned: true,
        }
    }

    fn literal(value: &Value) -> Self {
        let kind = match value {
            Value::Null => "NULL",
            Value::String(_) => "TEXT",
            Value::Bool(_) => "INTEGER",
            Value::Number(n) if n.is_i64() => "INTEGER",
            Value::Number(_) => "REAL",
            _ => "JSON",
        };
        Self::generated(kind, !value.is_null())
    }

    // The output of a coalesce or a conditional backfill must accommodate
    // either branch. JSON can hold mixed kinds, REAL can store both numeric kinds.
    pub fn or(self, fallback: Self) -> Self {
        let kind = match (self.kind, fallback.kind) {
            ("NULL", kind) | (kind, "NULL") => kind,
            (a, b) if a == b => a,
            ("REAL", "INTEGER") | ("INTEGER", "REAL") => "REAL",
            _ => "JSON",
        };
        Self::generated(kind, self.required || fallback.required)
    }

    pub fn fits(self, kind: &str, required: bool) -> bool {
        (!required || self.required)
            && (self.kind == kind
                || (self.assigned
                    && (self.kind == "NULL"
                        || kind == "JSON"
                        || (kind == "REAL" && self.kind == "INTEGER"))))
    }
}

impl Expression {
    pub(super) fn output<'a>(
        &'a self,
        fields: &std::collections::HashMap<&str, Field<'a>>,
    ) -> CoreResult<Field<'a>> {
        let input = |name: &str| {
            fields
                .get(name)
                .copied()
                .ok_or_else(|| invalid(format!("迁移表达式引用的源字段 {name} 不存在")))
        };
        Ok(match self {
            Self::Literal { value } => Field::literal(value),
            Self::Column { column, cast } => {
                let source = input(column)?;
                Field::generated(cast.as_deref().unwrap_or(source.kind), source.required)
            }
            Self::Concat { .. } | Self::Split { .. } => {
                for name in self.columns() {
                    if !matches!(input(name)?.kind, "TEXT" | "NULL") {
                        return Err(invalid("合并或拆分字段需要文本来源"));
                    }
                }
                Field::generated("TEXT", matches!(self, Self::Concat { .. }))
            }
            Self::Coalesce { columns, fallback } => {
                let mut result = Field::literal(fallback.as_ref().unwrap_or(&Value::Null));
                for name in columns {
                    result = result.or(input(name)?);
                }
                result
            }
        })
    }

    pub(super) fn columns(&self) -> &[String] {
        match self {
            Self::Literal { .. } => &[],
            Self::Column { column, .. } | Self::Split { column, .. } => {
                std::slice::from_ref(column)
            }
            Self::Concat { columns, .. } | Self::Coalesce { columns, .. } => columns,
        }
    }

    pub(super) fn validate(&self) -> CoreResult<()> {
        if !matches!(self, Self::Literal { .. }) && !(1..=32).contains(&self.columns().len()) {
            return Err(invalid("迁移表达式需要 1 到 32 个来源字段"));
        }
        match self {
            Self::Column {
                cast: Some(kind), ..
            } if !matches!(kind.as_str(), "TEXT" | "INTEGER" | "REAL" | "JSON") => {
                Err(invalid("不支持的字段转换类型"))
            }
            Self::Split { separator, .. } if separator.is_empty() => {
                Err(invalid("拆分字段时必须指定分隔符"))
            }
            _ => Ok(()),
        }
    }

    pub(super) fn evaluate(&self, row: &Map<String, Value>) -> CoreResult<Value> {
        let get = |col: &str| row.get(col).unwrap_or(&Value::Null);
        match self {
            Self::Literal { value } => Ok(value.clone()),
            Self::Column { column, cast } => match cast {
                Some(kind) => convert(get(column), kind),
                None => Ok(get(column).clone()),
            },
            Self::Coalesce { columns, fallback } => Ok(columns
                .iter()
                .map(|name| get(name))
                .find(|v| !v.is_null())
                .or(fallback.as_ref())
                .cloned()
                .unwrap_or_default()),
            Self::Concat { columns, separator } => {
                let mut result = String::new();
                for (i, col) in columns.iter().enumerate() {
                    let value = get(col);
                    if i > 0 {
                        result.push_str(separator);
                    }
                    if !value.is_null() {
                        result.push_str(
                            value
                                .as_str()
                                .ok_or_else(|| invalid("合并字段的来源必须是文本"))?,
                        );
                    }
                    if result.len() > 1024 * 1024 {
                        return Err(invalid("迁移结果超过单条记录上限"));
                    }
                }
                Ok(Value::String(result))
            }
            Self::Split {
                column,
                separator,
                index,
            } => {
                let value = get(column);
                if value.is_null() {
                    return Ok(Value::Null);
                }
                let text = value
                    .as_str()
                    .ok_or_else(|| invalid("拆分字段的来源必须是文本"))?;
                Ok(text
                    .split(separator)
                    .nth(usize::from(*index))
                    .map(Value::from)
                    .unwrap_or_default())
            }
        }
    }
}

fn convert(value: &Value, kind: &str) -> CoreResult<Value> {
    if value.is_null() {
        return Ok(Value::Null);
    }
    // SQLite CAST silently turns malformed numbers into zero. Reject those rows
    // and any precision loss instead of committing an apparently valid conversion.
    let converted = match kind {
        "TEXT" => Some(match value {
            Value::String(_) => value.clone(),
            _ => Value::String(serde_json::to_string(value)?),
        }),
        "INTEGER" => value
            .as_i64()
            .or_else(|| value.as_str().and_then(|s| s.parse::<i64>().ok()))
            .or_else(|| {
                value
                    .as_f64()
                    .filter(|n| n.fract() == 0. && n.abs() <= 9_007_199_254_740_991.)
                    .map(|n| n as i64)
            })
            .map(Value::from),
        "REAL" => {
            if value
                .as_i64()
                .is_some_and(|i| i.unsigned_abs() > 9_007_199_254_740_991)
            {
                return Err(invalid("整数超出安全浮点转换范围"));
            }
            value
                .as_f64()
                .or_else(|| value.as_str().and_then(|s| s.parse::<f64>().ok()))
                .filter(|n| n.is_finite() && (n.abs() <= 9_007_199_254_740_991. || value.is_f64()))
                .map(|n| json!(n))
        }
        "JSON" => match value {
            Value::String(text) => serde_json::from_str(text).ok(),
            _ => Some(value.clone()),
        },
        _ => None,
    };
    converted.ok_or_else(|| invalid(format!("无法将历史数据转换为 {kind}，已取消迁移")))
}
