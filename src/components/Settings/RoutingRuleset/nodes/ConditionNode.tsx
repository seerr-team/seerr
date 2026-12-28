import {
  CompanySelector,
  GenreSelector,
  KeywordSelector,
  StatusSelector,
  USCertificationSelector,
  UserSelector,
} from '@app/components/Selector';
import defineMessages from '@app/utils/defineMessages';
import { TrashIcon } from '@heroicons/react/24/solid';
import type { TmdbRegion } from '@server/api/themoviedb/interfaces';
import type { ConditionNodeData } from '@server/interfaces/api/routingRulesetInterfaces';
import type { Language } from '@server/lib/settings';
import { Handle, Position, useReactFlow } from '@xyflow/react';
import { sortBy } from 'lodash';
import { useMemo } from 'react';
import { useIntl } from 'react-intl';
import type { MultiValue } from 'react-select';
import Select from 'react-select';
import useSWR from 'swr';

const messages = defineMessages(
  'components.Settings.RoutingRuleset.ConditionNode',
  {
    genre: 'Genre',
    language: 'Original Language',
    keyword: 'Keyword',
    year: 'Year',
    rating: 'Rating',
    user: 'Requesting User',
    studio: 'Studio',
    network: 'Network',
    runtime: 'Runtime (min)',
    status: 'Status',
    originCountry: 'Origin Country',
    certification: 'Content Rating',
    trueLabel: 'True',
    falseLabel: 'False',
    selectField: 'Select field…',
    condition: 'Condition',
  }
);

type FieldType = ConditionNodeData['field'];

const FIELD_OPTIONS: FieldType[] = [
  'genre',
  'language',
  'keyword',
  'year',
  'rating',
  'runtime',
  'user',
  'studio',
  'network',
  'status',
  'originCountry',
  'certification',
];

const ENUM_FIELDS: FieldType[] = [
  'genre',
  'language',
  'keyword',
  'user',
  'studio',
  'network',
  'status',
  'originCountry',
];

const NUMERIC_FIELDS: FieldType[] = ['year', 'rating', 'runtime'];

const STRING_FIELDS: FieldType[] = ['certification'];

const TV_ONLY_FIELDS: FieldType[] = ['network', 'status', 'originCountry'];

const ALL_OPERATORS: {
  value: ConditionNodeData['operator'];
  label: string;
}[] = [
  { value: '==', label: '=' },
  { value: '!=', label: '≠' },
  { value: '<', label: '<' },
  { value: '<=', label: '≤' },
  { value: '>', label: '>' },
  { value: '>=', label: '≥' },
  { value: 'contains', label: 'contains' },
  { value: 'not_contains', label: 'not contains' },
];

function getOperatorsForField(field: FieldType) {
  if (ENUM_FIELDS.includes(field)) {
    return ALL_OPERATORS.filter(
      (op) => op.value === 'contains' || op.value === 'not_contains'
    );
  }
  if (NUMERIC_FIELDS.includes(field)) {
    return ALL_OPERATORS.filter(
      (op) => op.value !== 'contains' && op.value !== 'not_contains'
    );
  }
  if (STRING_FIELDS.includes(field)) {
    return ALL_OPERATORS.filter((op) => op.value === '==' || op.value === '!=');
  }
  return ALL_OPERATORS;
}

function getDefaultOperator(field: FieldType): ConditionNodeData['operator'] {
  if (ENUM_FIELDS.includes(field)) return 'contains';
  if (NUMERIC_FIELDS.includes(field)) return '==';
  if (STRING_FIELDS.includes(field)) return '==';
  return '==';
}

interface ConditionNodeProps {
  id: string;
  data: ConditionNodeData & { mediaType?: 'movie' | 'tv' };
}

const ConditionNode = ({ id, data }: ConditionNodeProps) => {
  const intl = useIntl();
  const { setNodes } = useReactFlow();
  const mediaType = data.mediaType ?? 'movie';

  const fieldMessages: Record<FieldType, string> = {
    genre: intl.formatMessage(messages.genre),
    language: intl.formatMessage(messages.language),
    keyword: intl.formatMessage(messages.keyword),
    year: intl.formatMessage(messages.year),
    rating: intl.formatMessage(messages.rating),
    user: intl.formatMessage(messages.user),
    studio: intl.formatMessage(messages.studio),
    network: intl.formatMessage(messages.network),
    runtime: intl.formatMessage(messages.runtime),
    status: intl.formatMessage(messages.status),
    originCountry: intl.formatMessage(messages.originCountry),
    certification: intl.formatMessage(messages.certification),
  };

  const availableFields = FIELD_OPTIONS.filter(
    (f) => mediaType === 'tv' || !TV_ONLY_FIELDS.includes(f)
  );

  const updateData = (updates: Partial<ConditionNodeData>) => {
    setNodes((nodes) =>
      nodes.map((node) =>
        node.id === id ? { ...node, data: { ...node.data, ...updates } } : node
      )
    );
  };

  const deleteNode = () => {
    setNodes((nodes) => nodes.filter((node) => node.id !== id));
  };

  const operators = data.field
    ? getOperatorsForField(data.field)
    : ALL_OPERATORS;

  const handleFieldChange = (newField: FieldType) => {
    const newOperator = getDefaultOperator(newField);
    updateData({ field: newField, operator: newOperator, value: '' });
  };

  const valueAsString = Array.isArray(data.value)
    ? data.value.join(',')
    : String(data.value ?? '');

  const renderValueSelector = () => {
    if (!data.field) return null;

    switch (data.field) {
      case 'genre':
        return (
          <div className="nodrag">
            <GenreSelector
              type={mediaType}
              isMulti
              defaultValue={valueAsString || undefined}
              onChange={(
                value: MultiValue<{ label: string; value: number }> | null
              ) => {
                updateData({
                  value: value ? value.map((v) => v.value) : [],
                });
              }}
            />
          </div>
        );

      case 'keyword':
        return (
          <div className="nodrag">
            <KeywordSelector
              isMulti
              defaultValue={valueAsString || undefined}
              onChange={(
                value: MultiValue<{ label: string; value: number }> | null
              ) => {
                updateData({
                  value: value ? value.map((v) => v.value) : [],
                });
              }}
            />
          </div>
        );

      case 'user':
        return (
          <div className="nodrag">
            <UserSelector
              isMulti
              defaultValue={valueAsString || undefined}
              onChange={(
                value: MultiValue<{ label: string; value: number }> | null
              ) => {
                updateData({
                  value: value ? value.map((v) => v.value) : [],
                });
              }}
            />
          </div>
        );

      case 'studio':
      case 'network':
        return (
          <div className="nodrag">
            <CompanySelector
              isMulti
              defaultValue={valueAsString || undefined}
              onChange={(
                value: MultiValue<{ label: string; value: number }> | null
              ) => {
                updateData({
                  value: value ? value.map((v) => v.value) : [],
                });
              }}
            />
          </div>
        );

      case 'status':
        return (
          <div className="nodrag">
            <StatusSelector
              isMulti
              defaultValue={
                valueAsString ? valueAsString.split(',').join('|') : undefined
              }
              onChange={(
                value: MultiValue<{ label: string; value: number }> | null
              ) => {
                updateData({
                  value: value ? value.map((v) => String(v.value)) : [],
                });
              }}
            />
          </div>
        );

      case 'language':
        return (
          <div className="nodrag">
            <LanguageNodeSelector
              value={valueAsString}
              onChange={(values) => {
                updateData({ value: values });
              }}
            />
          </div>
        );

      case 'originCountry':
        return (
          <div className="nodrag">
            <OriginCountrySelector
              value={valueAsString}
              onChange={(values) => {
                updateData({ value: values });
              }}
            />
          </div>
        );

      case 'certification':
        return (
          <div className="nodrag">
            <USCertificationSelector
              type={mediaType}
              certification={valueAsString || undefined}
              onChange={({ certification }) => {
                updateData({ value: certification ?? '' });
              }}
            />
          </div>
        );

      case 'year':
        return (
          <input
            type="number"
            value={Array.isArray(data.value) ? '' : (data.value ?? '')}
            onChange={(e) =>
              updateData({
                value: e.target.value ? Number(e.target.value) : '',
              })
            }
            placeholder="e.g. 2024"
            className="nodrag w-full rounded border border-gray-600 bg-gray-700 px-2 py-1 text-sm text-white placeholder-gray-400"
          />
        );

      case 'rating':
        return (
          <input
            type="number"
            step="0.1"
            min="0"
            max="10"
            value={Array.isArray(data.value) ? '' : (data.value ?? '')}
            onChange={(e) =>
              updateData({
                value: e.target.value ? Number(e.target.value) : '',
              })
            }
            placeholder="0 – 10"
            className="nodrag w-full rounded border border-gray-600 bg-gray-700 px-2 py-1 text-sm text-white placeholder-gray-400"
          />
        );

      case 'runtime':
        return (
          <input
            type="number"
            min="0"
            value={Array.isArray(data.value) ? '' : (data.value ?? '')}
            onChange={(e) =>
              updateData({
                value: e.target.value ? Number(e.target.value) : '',
              })
            }
            placeholder="Minutes"
            className="nodrag w-full rounded border border-gray-600 bg-gray-700 px-2 py-1 text-sm text-white placeholder-gray-400"
          />
        );

      default:
        return null;
    }
  };

  return (
    <div className="min-w-[250px] rounded-lg border-2 border-blue-500 bg-gray-800 shadow-lg">
      <Handle
        type="target"
        position={Position.Top}
        className="!h-3 !w-3 !border-2 !border-blue-400 !bg-blue-600"
      />
      <div className="flex items-center justify-between border-b border-gray-600 px-3 py-1.5">
        <span className="text-xs font-semibold uppercase tracking-wide text-blue-300">
          {intl.formatMessage(messages.condition)}
        </span>
        <button
          onClick={deleteNode}
          className="text-gray-400 transition hover:text-red-400"
        >
          <TrashIcon className="h-3.5 w-3.5" />
        </button>
      </div>
      <div className="nowheel space-y-2 p-3">
        <select
          value={data.field || ''}
          onChange={(e) => handleFieldChange(e.target.value as FieldType)}
          className="nodrag w-full rounded border border-gray-600 bg-gray-700 px-2 py-1 text-sm text-white"
        >
          <option value="">{intl.formatMessage(messages.selectField)}</option>
          {availableFields.map((field) => (
            <option key={field} value={field}>
              {fieldMessages[field]}
            </option>
          ))}
        </select>
        <select
          value={data.operator || '=='}
          onChange={(e) =>
            updateData({
              operator: e.target.value as ConditionNodeData['operator'],
            })
          }
          className="nodrag w-full rounded border border-gray-600 bg-gray-700 px-2 py-1 text-sm text-white"
        >
          {operators.map((op) => (
            <option key={op.value} value={op.value}>
              {op.label}
            </option>
          ))}
        </select>
        {renderValueSelector()}
      </div>
      <div className="flex justify-between px-3 pb-2">
        <div className="relative">
          <span className="text-xs font-medium text-green-400">
            {intl.formatMessage(messages.trueLabel)}
          </span>
          <Handle
            type="source"
            position={Position.Bottom}
            id="true"
            className="!-bottom-2.5 !left-2 !h-3 !w-3 !border-2 !border-green-400 !bg-green-600"
          />
        </div>
        <div className="relative">
          <span className="text-xs font-medium text-red-400">
            {intl.formatMessage(messages.falseLabel)}
          </span>
          <Handle
            type="source"
            position={Position.Bottom}
            id="false"
            className="!-bottom-2.5 !right-2 !h-3 !w-3 !border-2 !border-red-400 !bg-red-600"
            style={{ left: 'auto', right: '8px' }}
          />
        </div>
      </div>
    </div>
  );
};

// Inline language selector for condition nodes using the same /api/v1/languages endpoint
const LanguageNodeSelector = ({
  value,
  onChange,
}: {
  value: string;
  onChange: (values: string[]) => void;
}) => {
  const intl = useIntl();
  const { data: languages } = useSWR<Language[]>('/api/v1/languages');

  const sortedLanguages = useMemo(() => {
    if (!languages) return [];
    return sortBy(
      languages.map((lang) => ({
        ...lang,
        name:
          intl.formatDisplayName(lang.iso_639_1, {
            type: 'language',
            fallback: 'none',
          }) ?? lang.english_name,
      })),
      'name'
    );
  }, [intl, languages]);

  const options = sortedLanguages.map((lang) => ({
    label: lang.name,
    value: lang.iso_639_1,
  }));

  const codes = value ? value.split(',').filter(Boolean) : [];
  const selectedOptions = codes
    .map((code) => options.find((o) => o.value === code))
    .filter(Boolean) as { label: string; value: string }[];

  return (
    <Select
      isMulti
      options={options}
      value={selectedOptions}
      className="react-select-container"
      classNamePrefix="react-select"
      onChange={(newValue) => {
        onChange(newValue ? newValue.map((v) => v.value) : []);
      }}
    />
  );
};

// Inline origin country selector using the /api/v1/regions endpoint
const OriginCountrySelector = ({
  value,
  onChange,
}: {
  value: string;
  onChange: (values: string[]) => void;
}) => {
  const { data: regions } = useSWR<TmdbRegion[]>('/api/v1/regions');

  const options = useMemo(() => {
    if (!regions) return [];
    return sortBy(
      regions.map((r) => ({
        label: `${r.english_name} (${r.iso_3166_1})`,
        value: r.iso_3166_1,
      })),
      'label'
    );
  }, [regions]);

  const codes = value ? value.split(',').filter(Boolean) : [];
  const selectedOptions = codes
    .map((code) => options.find((o) => o.value === code))
    .filter(Boolean) as { label: string; value: string }[];

  return (
    <Select
      isMulti
      options={options}
      value={selectedOptions}
      className="react-select-container"
      classNamePrefix="react-select"
      onChange={(newValue) => {
        onChange(newValue ? newValue.map((v) => v.value) : []);
      }}
    />
  );
};

export default ConditionNode;
