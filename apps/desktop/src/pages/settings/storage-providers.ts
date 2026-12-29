export interface StorageConnection {
  endpoint: string;
  region: string;
  pathStyle: boolean;
}

interface StorageLocation {
  code: string;
  label: string;
  connection: StorageConnection;
}

export interface StorageProvider {
  id: string;
  name: string;
  locations?: StorageLocation[];
  bucketPlaceholder?: string;
  credentialsHint?: string;
}

// A datacenter code may differ from the signing region (e.g. DigitalOcean Spaces).
function locations(
  names: Record<string, string>,
  endpoint: (code: string) => string,
  signingRegion?: string,
): StorageLocation[] {
  return Object.entries(names).map(([code, label]) => ({
    code,
    label: `${label} · ${code}`,
    connection: { endpoint: endpoint(code), region: signingRegion ?? code, pathStyle: false },
  }));
}

const r2: StorageProvider = {
  id: 'r2',
  name: 'Cloudflare R2',
  credentialsHint: '使用 R2 API 令牌生成的 Access Key ID 和 Secret Access Key。',
};

const custom: StorageProvider = { id: 'custom', name: '自定义 S3（含 MinIO）' };

// Public S3 endpoints and region references are listed in docs/sync/provider-validation.md.
export const storageProviders: StorageProvider[] = [
  {
    id: 'bitiful',
    name: '缤纷云 S4',
    locations: locations({ 'cn-east-1': '华东' }, () => 'https://s3.bitiful.net'),
    credentialsHint: '请使用已获该存储桶访问权限的缤纷云子账户密钥。',
  },
  {
    id: 'qiniu',
    name: '七牛云 Kodo',
    bucketPlaceholder: '「空间概览」的 S3 空间名',
    locations: locations(
      {
        'cn-east-1': '华东 · 浙江',
        'cn-east-2': '华东 · 浙江 2',
        'cn-north-1': '华北 · 河北',
        'cn-south-1': '华南 · 广东',
        'us-north-1': '北美 · 洛杉矶',
        'ap-southeast-1': '亚太 · 新加坡',
        'ap-southeast-2': '亚太 · 河内',
        'ap-southeast-3': '亚太 · 胡志明市',
      },
      (region) => `https://s3.${region}.qiniucs.com`,
    ),
  },
  {
    id: 'aliyun',
    name: '阿里云 OSS',
    credentialsHint: '请填写阿里云的 AccessKey ID 和 AccessKey Secret。',
    locations: locations(
      {
        'cn-hangzhou': '杭州',
        'cn-shanghai': '上海',
        'cn-beijing': '北京',
        'cn-shenzhen': '深圳',
        'cn-guangzhou': '广州',
        'cn-chengdu': '成都',
        'cn-qingdao': '青岛',
        'cn-zhangjiakou': '张家口',
        'cn-huhehaote': '呼和浩特',
        'cn-wulanchabu': '乌兰察布',
        'cn-heyuan': '河源',
        'cn-wuhan-lr': '武汉',
        'cn-zhongwei': '中卫',
        'cn-hongkong': '中国香港',
        'ap-northeast-1': '东京',
        'ap-northeast-2': '首尔',
        'ap-southeast-1': '新加坡',
        'ap-southeast-3': '吉隆坡',
        'ap-southeast-5': '雅加达',
        'ap-southeast-6': '马尼拉',
        'ap-southeast-7': '曼谷',
        'ap-southeast-8': '柔佛',
        'us-west-1': '硅谷',
        'us-east-1': '弗吉尼亚',
        'na-south-1': '墨西哥',
        'sa-east-1': '圣保罗',
        'eu-central-1': '法兰克福',
        'eu-west-1': '伦敦',
        'eu-west-2': '巴黎',
        'eu-west-3': '阿姆斯特丹',
        'me-east-1': '迪拜',
      },
      (region) => `https://s3.oss-${region}.aliyuncs.com`,
    ),
  },
  {
    id: 'tencent',
    name: '腾讯云 COS',
    bucketPlaceholder: '带 APPID 的完整桶名',
    credentialsHint: 'Access Key 填写腾讯云的 SecretId，Secret Key 填写 SecretKey。',
    locations: locations(
      {
        'ap-guangzhou': '广州',
        'ap-beijing': '北京',
        'ap-shanghai': '上海',
        'ap-nanjing': '南京',
        'ap-chengdu': '成都',
        'ap-chongqing': '重庆',
        'ap-hongkong': '中国香港',
        'ap-singapore': '新加坡',
        'ap-jakarta': '雅加达',
        'ap-seoul': '首尔',
        'ap-bangkok': '曼谷',
        'ap-tokyo': '东京',
        'ap-osaka': '大阪',
        'me-saudi-arabia': '利雅得',
        'na-siliconvalley': '硅谷',
        'na-ashburn': '弗吉尼亚',
        'sa-saopaulo': '圣保罗',
        'eu-frankfurt': '法兰克福',
      },
      (region) => `https://cos.${region}.myqcloud.com`,
    ),
  },
  {
    id: 'volcengine',
    name: '火山引擎 TOS',
    locations: locations(
      {
        'cn-beijing': '北京',
        'cn-guangzhou': '广州',
        'cn-shanghai': '上海',
        'cn-hongkong': '中国香港',
        'ap-southeast-1': '柔佛',
        'ap-southeast-3': '雅加达',
      },
      (region) => `https://tos-s3-${region}.volces.com`,
    ),
  },
  {
    id: 'baidu',
    name: '百度智能云 BOS',
    locations: locations(
      { bj: '北京', gz: '广州', su: '苏州', bd: '保定' },
      (region) => `https://s3.${region}.bcebos.com`,
    ),
  },
  {
    id: 'aws',
    name: 'Amazon S3',
    locations: locations(
      {
        'us-east-1': '弗吉尼亚北部',
        'cn-north-1': '北京',
        'cn-northwest-1': '宁夏',
        'ap-east-1': '中国香港',
        'ap-east-2': '中国台北',
        'ap-northeast-1': '东京',
        'ap-northeast-2': '首尔',
        'ap-northeast-3': '大阪',
        'ap-southeast-1': '新加坡',
        'ap-southeast-2': '悉尼',
        'ap-southeast-3': '雅加达',
        'ap-southeast-4': '墨尔本',
        'ap-southeast-5': '马来西亚',
        'ap-southeast-6': '新西兰',
        'ap-southeast-7': '泰国',
        'ap-south-1': '孟买',
        'ap-south-2': '海得拉巴',
        'us-east-2': '俄亥俄',
        'us-west-1': '加利福尼亚北部',
        'us-west-2': '俄勒冈',
        'ca-central-1': '加拿大中部',
        'ca-west-1': '卡尔加里',
        'mx-central-1': '墨西哥中部',
        'sa-east-1': '圣保罗',
        'sa-west-1': '智利',
        'eu-central-1': '法兰克福',
        'eu-central-2': '苏黎世',
        'eu-west-1': '爱尔兰',
        'eu-west-2': '伦敦',
        'eu-west-3': '巴黎',
        'eu-north-1': '斯德哥尔摩',
        'eu-south-1': '米兰',
        'eu-south-2': '西班牙',
        'af-south-1': '开普敦',
        'il-central-1': '特拉维夫',
        'me-central-1': '阿联酋',
        'me-south-1': '巴林',
      },
      // Let the AWS SDK resolve the endpoint for the selected partition and region.
      () => '',
    ),
  },
  r2,
  {
    id: 'b2',
    name: 'Backblaze B2',
    credentialsHint: 'Access Key 填写 keyID，Secret Key 填写 applicationKey。',
    locations: locations(
      {
        'us-west-004': '美国西部',
        'us-west-002': '美国西部',
        'us-east-005': '美国东部',
        'eu-central-003': '欧洲中部',
      },
      (region) => `https://s3.${region}.backblazeb2.com`,
    ),
  },
  {
    id: 'wasabi',
    name: 'Wasabi',
    locations: locations(
      {
        'us-east-1': '弗吉尼亚北部 1',
        'us-east-2': '弗吉尼亚北部 2',
        'us-central-1': '得克萨斯',
        'us-west-1': '俄勒冈',
        'ca-central-1': '多伦多',
        'eu-central-1': '阿姆斯特丹',
        'eu-central-2': '法兰克福',
        'eu-west-1': '伦敦',
        'eu-west-2': '巴黎',
        'eu-south-1': '米兰',
        'ap-northeast-1': '东京',
        'ap-northeast-2': '大阪',
        'ap-southeast-1': '新加坡',
        'ap-southeast-2': '悉尼',
      },
      (region) => `https://s3.${region}.wasabisys.com`,
    ),
  },
  {
    id: 'digitalocean',
    name: 'DigitalOcean Spaces',
    locations: locations(
      {
        nyc3: '纽约',
        sgp1: '新加坡',
        ams3: '阿姆斯特丹',
        sfo2: '旧金山 2',
        sfo3: '旧金山 3',
        lon1: '伦敦',
        fra1: '法兰克福',
        tor1: '多伦多',
        blr1: '班加罗尔',
        syd1: '悉尼',
        atl1: '亚特兰大',
        ric1: '里士满',
        mkc1: '堪萨斯城',
      },
      (code) => `https://${code}.digitaloceanspaces.com`,
      'us-east-1',
    ),
  },
  custom,
];

export function r2Endpoint(accountId: string) {
  const id = accountId.trim().toLowerCase();
  return /^[a-f0-9]{32}$/.test(id) ? `https://${id}.r2.cloudflarestorage.com` : '';
}

export function r2AccountId(endpoint: string) {
  return /^https:\/\/([a-f0-9]{32})\.r2\.cloudflarestorage\.com$/.exec(endpoint)?.[1] ?? '';
}

export function defaultConnection(provider: StorageProvider): StorageConnection {
  if (provider.id === r2.id) return { endpoint: '', region: 'auto', pathStyle: true };
  return (
    provider.locations?.[0].connection ?? { endpoint: '', region: 'us-east-1', pathStyle: true }
  );
}

export function storageLocation(provider: StorageProvider, config: StorageConnection) {
  return provider.locations?.find(
    ({ connection }) =>
      connection.endpoint === config.endpoint &&
      connection.region === config.region &&
      connection.pathStyle === config.pathStyle,
  );
}

// Keep the existing on-disk S3 schema. Only infer presets on an exact match.
export function storageProviderFor(config: StorageConnection) {
  if (config.region === 'auto' && config.pathStyle && r2AccountId(config.endpoint)) return r2;
  return storageProviders.find((provider) => storageLocation(provider, config)) ?? custom;
}
