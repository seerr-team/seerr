import Alert from '@app/components/Common/Alert';
import Button from '@app/components/Common/Button';
import {
  ArrowDownTrayIcon,
  ArrowUpTrayIcon,
  CheckCircleIcon,
  ServerIcon,
  SignalIcon,
} from '@heroicons/react/24/outline';
import axios from 'axios';
import { useRef, useState } from 'react';
import { useIntl } from 'react-intl';
import type { Source } from './api';
import { endpoint, headers, importError } from './api';
import m from './messages';

const commands = {
  SQLite: 'sqlite3 -bail -readonly Ombi.db < ombi-export.sql > history.jsonl',
  MySQL:
    'mysql --defaults-file=reader.cnf --batch --raw --skip-column-names --default-character-set=utf8mb4 ombi < ombi-export.sql > history.jsonl',
  MariaDB:
    'mariadb --defaults-file=reader.cnf --batch --raw --skip-column-names --default-character-set=utf8mb4 ombi < ombi-export.sql > history.jsonl',
};
interface Props {
  busy: boolean;
  submit: (source: Source) => void;
  clearError: () => void;
}
const SourcePicker = ({ busy, submit, clearError }: Props) => {
  const { formatMessage: t } = useIntl();
  const fileInput = useRef<HTMLInputElement>(null);
  const [engine, setEngine] = useState<keyof typeof commands>('SQLite');
  const [direct, setDirect] = useState(true);
  const [url, setUrl] = useState('');
  const [key, setKey] = useState('');
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState<ReturnType<typeof importError>>();
  const [totals, setTotals] = useState<{ movies: number; shows: number }>();
  function invalidate() {
    setTotals(undefined);
    setError(undefined);
    clearError();
  }
  async function test() {
    invalidate();
    setTesting(true);
    try {
      const { data } = await axios.post<{ movies: number; shows: number }>(
        endpoint,
        { url: url.trim(), test: true, mapping: {} },
        { headers: headers(key.trim()) }
      );
      setTotals(data);
    } catch (e) {
      setError(importError(e));
    } finally {
      setTesting(false);
    }
  }
  return (
    <fieldset disabled={testing} className="min-w-0">
      <div className="form-row">
        <div className="group-label sm:mt-2" id="ombi-source">
          {t(m.file)}
        </div>
        <div
          role="group"
          aria-labelledby="ombi-source"
          className="form-input-area inline-flex max-w-full justify-self-start rounded-md shadow-sm"
        >
          {[true, false].map((api) => (
            <Button
              key={String(api)}
              className="relative min-w-0 whitespace-normal px-3 first:rounded-r-none last:-ml-px last:rounded-l-none focus-visible:z-20 focus-visible:ring-2 focus-visible:ring-indigo-400 aria-pressed:z-10 sm:px-4"
              aria-pressed={api === direct}
              buttonType={api === direct ? 'primary' : 'default'}
              onClick={() => {
                if (direct === api) return;
                invalidate();
                setDirect(api);
                setKey('');
              }}
            >
              {api ? <ServerIcon /> : <ArrowUpTrayIcon />}
              <span>{t(api ? m.direct : m.upload)}</span>
            </Button>
          ))}
        </div>
      </div>
      {direct ? (
        <>
          <div className="form-row">
            <label htmlFor="ombi-url" className="text-label">
              {t(m.url)}
              <span className="label-required">*</span>
              <span className="label-tip">{t(m.connectHelp)}</span>
            </label>
            <div className="form-input-area">
              <div className="form-input-field">
                <input
                  id="ombi-url"
                  required
                  type="text"
                  inputMode="url"
                  aria-invalid={error === m.address || error === m.unreachable}
                  aria-describedby={error ? 'ombi-connection-error' : undefined}
                  autoComplete="off"
                  maxLength={2048}
                  value={url}
                  placeholder="https://media.example.org/ombi"
                  onChange={(e) => {
                    invalidate();
                    setUrl(e.target.value);
                  }}
                />
              </div>
            </div>
          </div>
          <div className="form-row">
            <label htmlFor="ombi-key" className="text-label">
              {t(m.key)}
              <span className="label-required">*</span>
              <span className="label-tip">{t(m.keyHelp)}</span>
            </label>
            <div className="form-input-area">
              <div className="form-input-field">
                <input
                  id="ombi-key"
                  required
                  type="password"
                  aria-invalid={error === m.access}
                  aria-describedby={error ? 'ombi-connection-error' : undefined}
                  autoComplete="off"
                  maxLength={256}
                  value={key}
                  onChange={(e) => {
                    invalidate();
                    setKey(e.target.value);
                  }}
                />
              </div>
              <p className="mt-2 max-w-xl text-sm text-gray-400">
                {t(m.credentials)}
              </p>
            </div>
          </div>
          {error && (
            <div className="mt-5" id="ombi-connection-error" role="alert">
              <Alert type="error" title={t(error)} />
            </div>
          )}
          {totals && (
            <div
              role="status"
              className="mt-5 flex items-center gap-2 text-sm text-green-300"
            >
              <CheckCircleIcon className="h-5 w-5 shrink-0" />
              {t(m.connected, totals)}
            </div>
          )}
          <div className="actions flex flex-wrap justify-end gap-3">
            <Button
              buttonType={totals ? 'default' : 'primary'}
              disabled={!key.trim() || !url.trim()}
              onClick={test}
            >
              <SignalIcon />
              <span>{t(testing ? m.testing : m.test)}</span>
            </Button>
            {totals && (
              <Button
                buttonType="primary"
                onClick={() => submit({ url: url.trim(), key: key.trim() })}
              >
                <ArrowDownTrayIcon />
                <span>{t(busy ? m.fetching : m.fetch)}</span>
              </Button>
            )}
          </div>
        </>
      ) : (
        <>
          <div className="form-row">
            <label className="text-label" htmlFor="ombi-database">
              {t(m.database)}
              <span className="label-tip">{t(m.exportHelp)}</span>
            </label>
            <div className="form-input-area min-w-0">
              <div className="flex max-w-xl flex-wrap items-center gap-3">
                <div className="w-40">
                  <select
                    id="ombi-database"
                    value={engine}
                    onChange={(e) =>
                      setEngine(e.target.value as keyof typeof commands)
                    }
                  >
                    {Object.keys(commands).map((name) => (
                      <option key={name}>{name}</option>
                    ))}
                  </select>
                </div>
                <Button as="a" href={endpoint + '/export.sql'} download>
                  <ArrowDownTrayIcon />
                  <span>{t(m.download)}</span>
                </Button>
              </div>
              <pre className="mt-3 max-w-xl whitespace-pre-wrap break-words rounded-md bg-gray-800 p-3 text-xs leading-5 text-indigo-200">
                {commands[engine]}
              </pre>
              <p className="mt-3 max-w-xl text-sm text-gray-400">
                {t(m.commands)}
              </p>
            </div>
          </div>
          <div className="form-row">
            <label className="text-label" htmlFor="ombi-file">
              {t(m.historyFile)}
              <span className="label-tip">{t(m.fileHelp)}</span>
            </label>
            <div className="form-input-area">
              <Button
                buttonType="primary"
                onClick={() => fileInput.current?.click()}
              >
                <ArrowUpTrayIcon />
                <span>{t(busy ? m.reading : m.select)}</span>
              </Button>
              <input
                id="ombi-file"
                ref={fileInput}
                hidden
                type="file"
                accept=".jsonl"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (f) void submit(f);
                }}
              />
              <p className="mt-2 max-w-xl text-sm text-gray-400">
                {t(m.privacy)}
              </p>
            </div>
          </div>
        </>
      )}
    </fieldset>
  );
};
export default SourcePicker;
