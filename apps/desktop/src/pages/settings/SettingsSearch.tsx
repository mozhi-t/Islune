import { ArrowRight, Search } from 'lucide-react';
import { Button, ComboBox, Input, ListBox, SearchField } from '@islune/ui';
import type { SettingsSearchResult } from './settings-search';

type SearchProps = {
  query: string;
  results: SettingsSearchResult[];
  onQueryChange: (query: string) => void;
  onSelect: (result: SettingsSearchResult) => void;
};

const showAllKey = 'all-results';
const suggestionLimit = 5;
type SearchOption = Pick<SettingsSearchResult, 'id' | 'title'> & {
  category?: SettingsSearchResult['category'];
};

export function SettingsSearch({
  query,
  results,
  onQueryChange,
  onSelect,
  onShowAll,
}: SearchProps & { onShowAll: () => void }) {
  const suggestions: SearchOption[] = !query.trim()
    ? []
    : results.length
      ? [...results.slice(0, suggestionLimit), { id: showAllKey, title: '显示所有结果' }]
      : [{ id: 'no-results', title: '找不到匹配的设置' }];
  return (
    <ComboBox
      aria-label="搜索设置"
      className="settings-search"
      inputValue={query}
      onInputChange={onQueryChange}
      items={suggestions}
      selectedKey={null}
      onSelectionChange={(key) => {
        if (key === showAllKey) {
          onShowAll();
          return;
        }
        const result = results.find((entry) => entry.id === key);
        if (result) onSelect(result);
      }}
      menuTrigger="input"
      allowsCustomValue
      allowsEmptyCollection
    >
      <div className="settings-search-group">
        <Search className="settings-search-icon" size={17} aria-hidden="true" />
        <Input
          variant="secondary"
          className="settings-search-input"
          placeholder="搜索设置"
          onKeyDown={(event) => {
            if (
              event.key !== 'Enter' ||
              event.nativeEvent.isComposing ||
              event.nativeEvent.keyCode === 229 ||
              event.currentTarget.getAttribute('aria-activedescendant') ||
              !query.trim()
            )
              return;
            event.preventDefault();
            onShowAll();
          }}
        />
      </div>
      {!!query.trim() && (
        <ComboBox.Popover className="settings-search-popover" placement="bottom start" offset={6}>
          <ListBox<SearchOption> className="settings-search-options" disabledKeys={['no-results']}>
            {(result) => (
              <ListBox.Item
                id={result.id}
                className={
                  result.id === showAllKey ? 'settings-search-show-all' : 'settings-search-option'
                }
                textValue={result.title}
              >
                <span>{result.title}</span>
                {result.category && <small>{result.category}</small>}
                {result.id === showAllKey && <ArrowRight size={15} aria-hidden="true" />}
              </ListBox.Item>
            )}
          </ListBox>
        </ComboBox.Popover>
      )}
    </ComboBox>
  );
}

export function SettingsResultsSearch({
  query,
  onQueryChange,
}: Pick<SearchProps, 'query' | 'onQueryChange'>) {
  return (
    <SearchField
      aria-label="搜索设置"
      className="settings-search"
      value={query}
      onChange={onQueryChange}
      autoFocus
    >
      <SearchField.Group className="settings-search-group">
        <SearchField.SearchIcon className="settings-search-icon" />
        <SearchField.Input className="settings-search-input" placeholder="搜索设置" />
        <SearchField.ClearButton aria-label="清空搜索" />
      </SearchField.Group>
    </SearchField>
  );
}

export function SettingsSearchResults({
  query,
  results,
  onSelect,
}: Pick<SearchProps, 'query' | 'results' | 'onSelect'>) {
  return (
    <div aria-label="匹配的设置">
      <p className="settings-results-status" role="status">
        {query.trim()
          ? results.length
            ? `${results.length} 项匹配的设置`
            : '找不到匹配的设置'
          : '输入关键词以搜索设置'}
      </p>
      {!!results.length && (
        <ul className="settings-results-list">
          {results.map((result) => (
            <li key={result.id}>
              <Button className="settings-result" variant="ghost" onClick={() => onSelect(result)}>
                <span>
                  <strong>{result.title}</strong>
                  <small>{result.category}</small>
                </span>
                <ArrowRight size={16} aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
