import Alert from '@app/components/Common/Alert';
import Button from '@app/components/Common/Button';
import PageTitle from '@app/components/Common/PageTitle';
import { CheckCircleIcon, CheckIcon } from '@heroicons/react/24/outline';
import { ombiFileLimit, skipReasons } from '@server/constants/ombi';
import type { OmbiReport } from '@server/lib/ombi/import';
import axios from 'axios';
import { useMemo, useRef, useState } from 'react';
import { useIntl } from 'react-intl';
import AccountMapping from './AccountMapping';
import Choices from './Choices';
import Correction, { rowId } from './Correction';
import RequestRow from './RequestRow';
import SourcePicker from './Source';
import type { Source } from './api';
import { endpoint, headers, importError } from './api';
import m from './messages';

const steps = [m.file, m.accounts, m.review, m.results];
const pageSize = 20;
type Row = OmbiReport['rows'][number];
function focusItem(id: string) {
  requestAnimationFrame(() => {
    const target = document.getElementById(id);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'start' });
  });
}
const SettingsOmbi = () => {
  const { formatMessage: t } = useIntl();
  const [selectedSource, setSelectedSource] = useState<Source>();
  const [report, setReport] = useState<OmbiReport>();
  const [users, setUsers] = useState<Record<string, number>>({});
  const [media, setMedia] = useState<Record<string, number>>({});
  const [editing, setEditing] = useState('');
  const [notice, setNotice] = useState('');
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState('');
  const [page, setPage] = useState(0);
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const title = useRef<HTMLHeadingElement>(null);
  const done = step === 3;
  function go(to: number) {
    setEditing('');
    setNotice('');
    setStep(to);
    setError('');
    setConfirmed(false);
    setPage(0);
    setFilter('all');
    setQuery('');
    title.current?.focus({ preventScroll: true });
    title.current?.scrollIntoView({ block: 'start' });
  }
  function reset() {
    setSelectedSource(undefined);
    setReport(undefined);
    setUsers({});
    setMedia({});
    setDirty(false);
    go(0);
  }
  function showRow(rows: Row[], id: string) {
    const index = rows.findIndex((row) => rowId(row) === id);
    if (index < 0) return;
    setFilter('all');
    setQuery('');
    setPage(Math.floor(index / pageSize));
    focusItem(id);
  }

  async function submit(selected: Source, apply = false, corrections = media) {
    setError('');
    if (selected instanceof File && selected.size > ombiFileLimit) {
      setError(t(m.size));
      return;
    }
    if (
      selected instanceof File &&
      (!selected.name.toLowerCase().endsWith('.jsonl') || !selected.size)
    ) {
      setError(t(m.invalid));
      return;
    }
    if (apply && (editing || dirty || !confirmed || !report?.eligible)) return;
    setBusy(true);
    try {
      const source =
        selected instanceof File ? await selected.text() : undefined;
      if (
        source !== undefined &&
        (!source.trimStart().startsWith('{') || source.includes('\u0000'))
      ) {
        setError(t(m.invalid));
        return;
      }
      const { data } = await axios.post<OmbiReport>(
        endpoint,
        {
          source,
          url: selected instanceof File ? undefined : selected.url,
          mapping: {
            users,
            media: corrections,
          },
          review: apply ? { digest: report?.digest, confirmed } : undefined,
        },
        {
          headers: headers(selected instanceof File ? undefined : selected.key),
        }
      );
      setSelectedSource(
        apply && !(selected instanceof File)
          ? { url: selected.url, key: '' }
          : selected
      );
      setReport(data);
      setDirty(false);
      if (
        !apply &&
        report &&
        report.mappingFingerprint !== data.mappingFingerprint
      ) {
        setUsers({});
        setMedia({});
        go(1);
        setError(t(m.sourceChanged));
        return;
      }
      setMedia(corrections);
      go(apply ? 3 : step === 0 ? 1 : 2);
      if (editing) {
        showRow(data.rows, editing);
        const row = data.rows.find((r) => rowId(r) === editing);
        if (row) setNotice(t(m.updated, { title: row.title || row.key }));
      }
    } catch (e) {
      const response = axios.isAxiosError(e) ? e.response : undefined;
      const line = /^Invalid Ombi export at line (\d+)/.exec(
        response?.data?.message ?? ''
      );
      setError(line ? t(m.invalidLine, { line: line[1] }) : t(importError(e)));
      if (apply) {
        setDirty(true);
        setConfirmed(false);
      }
    } finally {
      setBusy(false);
    }
  }
  const { owners, targets, counts, details, requesters } = useMemo(() => {
    const owners = new Map(report?.owners.map((o) => [o.id, o]));
    const targets = new Map(
      report?.users.map((u) => [u.id, u.name || '#' + u.id])
    );
    const counts = new Map<string, number>();
    const details = new Map<string, string[]>();
    for (const row of report?.rows ?? [])
      if (row.user) counts.set(row.user, (counts.get(row.user) ?? 0) + 1);
    for (const season of report?.seasonDetails ?? []) {
      const key = 'tv:' + season.child;
      const list = details.get(key) ?? [];
      list.push(
        'S' +
          season.number +
          ' · ' +
          (season.episodes === 0
            ? t(m.noEpisodes)
            : season.requested === 0
              ? t(m.unmarked)
              : t(m.episodes, {
                  requested: season.requested,
                  total: season.episodes,
                }))
      );
      details.set(key, list);
    }
    const requesters = report?.owners.filter((o) => counts.has(o.id)) ?? [];
    return { owners, targets, counts, details, requesters };
  }, [report, t]);
  const rows = useMemo(
    () =>
      report?.rows.filter((r) => {
        if (
          (filter === 'warnings' && !r.possibleDuplicateId) ||
          (filter === 'corrected' && r.originalTmdb === undefined) ||
          (filter === 'eligible' && r.skip) ||
          (filter === 'skipped' &&
            (!r.skip || r.skip === skipReasons.duplicate)) ||
          (filter === 'duplicates' && r.skip !== skipReasons.duplicate)
        )
          return false;
        return [
          r.key,
          r.title,
          r.user,
          owners.get(r.user ?? '')?.name,
          targets.get(r.target ?? 0),
          r.tmdb,
        ]
          .join(' ')
          .toLowerCase()
          .includes(query.trim().toLowerCase());
      }) ?? [],
    [report, filter, query, owners, targets]
  );
  const pages = Math.ceil(
    (step === 1 ? requesters.length : rows.length) / pageSize
  );
  const start = page * pageSize;
  const duplicates =
    report?.rows.filter((r) => r.skip === skipReasons.duplicate).length ?? 0;
  const warnings =
    report?.rows.filter((row) => row.possibleDuplicateId).length ?? 0;
  const corrected =
    report?.rows.filter((row) => row.originalTmdb !== undefined).length ?? 0;
  const mapped = Object.keys(users).length;
  function changePage(next: number) {
    setPage(next);
    focusItem(step === 1 ? 'ombi-accounts' : 'ombi-requests');
  }
  const pagination = pages > 1 && (
    <div className="my-4 flex items-center justify-between text-sm text-gray-300">
      <Button
        disabled={!page || !!editing}
        onClick={() => changePage(page - 1)}
      >
        {t(m.previous)}
      </Button>
      {t(m.page, { page: page + 1, total: pages })}
      <Button
        disabled={page + 1 >= pages || !!editing}
        onClick={() => changePage(page + 1)}
      >
        {t(m.more)}
      </Button>
    </div>
  );
  return (
    <section className="pb-12 sm:pb-0">
      <PageTitle title={t(m.title)} />
      <h1
        className="heading scroll-mt-20 focus:outline-none"
        tabIndex={-1}
        ref={title}
      >
        {t(m.title)}
      </h1>
      <p className="description">{t(m.intro)}</p>
      <ol className="mt-6 flex items-start">
        {steps.map((label, i) => (
          <li
            key={label.id}
            aria-current={i === step ? 'step' : undefined}
            className={`flex flex-1 flex-col items-center gap-2 border-b-2 pb-3 text-xs font-medium sm:flex-row sm:text-sm ${i <= step ? 'border-indigo-500 text-white' : 'border-gray-700 text-gray-400'}`}
          >
            <span
              className={`flex h-6 w-6 items-center justify-center rounded-full ${i <= step ? 'bg-indigo-600' : 'bg-gray-800'}`}
            >
              {i < step ? <CheckIcon className="h-4 w-4" /> : i + 1}
            </span>
            {t(label)}
          </li>
        ))}
      </ol>
      <fieldset
        disabled={busy}
        className={step === 0 ? 'min-w-0' : 'mt-6 min-w-0 space-y-5'}
        aria-busy={busy}
      >
        {step === 0 && (
          <SourcePicker
            busy={busy}
            submit={submit}
            clearError={() => setError('')}
          />
        )}
        {selectedSource && report && (
          <>
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-sm text-gray-300">
                {'name' in selectedSource
                  ? selectedSource.name
                  : selectedSource.url}
              </span>
              <Button onClick={reset}>{t(m.reset)}</Button>
            </div>
            {step === 1 ? (
              <>
                {error && (
                  <div role="alert">
                    <Alert type="error" title={error} />
                  </div>
                )}
                <AccountMapping
                  accounts={report.users}
                  requesters={requesters.slice(start, start + pageSize)}
                  counts={counts}
                  total={requesters.length}
                  users={users}
                  setUsers={setUsers}
                />
                {pagination}
                <Choices
                  setBusy={setBusy}
                  report={report}
                  mapping={{ users, media }}
                  onLoad={(choices) => {
                    setUsers(choices.users);
                    setMedia(choices.media);
                    setPage(0);
                    setConfirmed(false);
                  }}
                />
                <div className="actions flex flex-wrap items-center justify-end gap-3">
                  {!mapped && requesters.length > 0 && (
                    <span className="text-sm text-gray-300">
                      {t(m.chooseOne)}
                    </span>
                  )}
                  <Button
                    buttonType="primary"
                    disabled={!mapped && !!requesters.length}
                    onClick={() => submit(selectedSource)}
                  >
                    {t(busy ? m.busy : m.next)}
                  </Button>
                </div>
              </>
            ) : (
              <>
                {done && (
                  <div
                    role="status"
                    className="rounded-lg border border-green-600 bg-green-900/30 p-4"
                  >
                    <h2 className="flex items-center gap-2 font-semibold">
                      <CheckCircleIcon className="h-6 w-6 text-green-400" />
                      {t(m.success)}
                    </h2>
                    <p className="mt-2 text-sm">{t(m.successHelp)}</p>
                    <Button as="a" className="mt-3" href="/requests?filter=all">
                      {t(m.history)}
                    </Button>
                  </div>
                )}
                <p className="sr-only" role="status">
                  {notice}
                </p>
                <dl className="grid grid-cols-3 gap-3 border-y border-gray-700 py-4 lg:grid-cols-6">
                  {(
                    [
                      [done ? m.imported : m.ready, report.eligible],
                      [m.skipped, report.skipped - duplicates],
                      [m.duplicates, duplicates],
                      [m.movies, report.movies],
                      [m.tv, report.tv],
                      [m.seasons, report.seasons],
                    ] as const
                  ).map(([label, count]) => (
                    <div key={label.id}>
                      <dt className="text-xs text-gray-300">{t(label)}</dt>
                      <dd className="text-xl font-semibold">{count}</dd>
                    </div>
                  ))}
                </dl>
                {!done && (
                  <>
                    <div className="max-w-4xl space-y-1 text-sm text-gray-400">
                      <p>{t(m.status)}</p>
                      <p>{t(m.verify)}</p>
                    </div>
                  </>
                )}
                {done && <Choices report={report} mapping={{ users, media }} />}
                {!done && corrected > 0 && (
                  <div className="flex flex-wrap items-center gap-2 text-sm text-gray-300">
                    <Button
                      disabled={!!editing}
                      onClick={() => {
                        setFilter('corrected');
                        setPage(0);
                        setQuery('');
                        focusItem('ombi-requests');
                      }}
                    >
                      {t(m.reviewChanges)} ({corrected})
                    </Button>
                    {t(m.choicesWarning)}
                  </div>
                )}
                {warnings > 0 && (
                  <p className="text-sm text-yellow-300">
                    {t(m.warningCount, { count: warnings })}
                  </p>
                )}
                <div
                  id="ombi-requests"
                  tabIndex={-1}
                  className={`grid scroll-mt-20 gap-3 outline-none ${done ? 'sm:grid-cols-2' : 'sm:grid-cols-[minmax(0,1fr)_minmax(11rem,1fr)_auto]'}`}
                >
                  <input
                    type="text"
                    role="searchbox"
                    aria-label={t(m.search)}
                    placeholder={t(m.search)}
                    disabled={!!editing}
                    value={query}
                    onChange={(e) => {
                      setQuery(e.target.value);
                      setPage(0);
                    }}
                  />
                  <select
                    aria-label={t(m.filter)}
                    disabled={!!editing}
                    value={filter}
                    onChange={(e) => {
                      setFilter(e.target.value);
                      setPage(0);
                    }}
                  >
                    {warnings > 0 && (
                      <option value="warnings">
                        {t(m.warnings)} ({warnings})
                      </option>
                    )}
                    {corrected > 0 && (
                      <option value="corrected">
                        {t(m.overrideFilter)} ({corrected})
                      </option>
                    )}
                    <option value="all">{t(m.all)}</option>
                    <option value="eligible">
                      {t(done ? m.imported : m.ready)}
                    </option>
                    <option value="skipped">{t(m.skipped)}</option>
                    <option value="duplicates">{t(m.duplicates)}</option>
                  </select>
                  {!done && (
                    <Button
                      onClick={() => focusItem(editing || 'ombi-confirm')}
                    >
                      {t(editing ? m.findEdit : m.jump)}
                    </Button>
                  )}
                </div>
                {(filter !== 'all' || query) && (
                  <p className="text-sm text-gray-300">
                    {t(m.showing, {
                      visible: rows.length,
                      total: report.rows.length,
                    })}
                  </p>
                )}
                {!rows.length && <p>{t(m.empty)}</p>}
                <div className="divide-y divide-gray-700">
                  {rows.slice(start, start + pageSize).map((r) => {
                    return (
                      <RequestRow
                        key={rowId(r)}
                        row={r}
                        owner={owners.get(r.user ?? '')?.name}
                        destination={targets.get(r.target ?? 0)}
                        details={details.get(r.key)}
                        done={done}
                        editing={editing}
                        onJump={(key) => {
                          const other = report.rows.find(
                            (row) => row.key === key
                          );
                          if (other) showRow(report.rows, rowId(other));
                        }}
                        onEdit={() => {
                          setEditing(rowId(r));
                          setError('');
                          setConfirmed(false);
                          setNotice('');
                        }}
                      >
                        {editing === rowId(r) && (
                          <Correction
                            row={r}
                            error={error}
                            onCancel={() => {
                              setEditing('');
                              setError('');
                              focusItem(rowId(r));
                            }}
                            onSave={(id) => {
                              const corrections = { ...media };
                              if (id) corrections[r.key] = id;
                              else delete corrections[r.key];
                              void submit(selectedSource, false, corrections);
                            }}
                          />
                        )}
                      </RequestRow>
                    );
                  })}
                </div>
                {pagination}
                {!done && (
                  <>
                    <div
                      id="ombi-confirm"
                      tabIndex={-1}
                      className="actions scroll-mt-20 space-y-5 outline-none"
                    >
                      {editing ? (
                        <button
                          className="text-left text-sm text-indigo-300 underline"
                          onClick={() => focusItem(editing)}
                        >
                          {t(m.editing)}
                        </button>
                      ) : dirty ? (
                        <Alert type="info">{t(m.changed)}</Alert>
                      ) : report.eligible ? (
                        <label className="flex cursor-pointer items-start gap-3 text-sm font-medium text-gray-200">
                          <input
                            type="checkbox"
                            checked={confirmed}
                            onChange={(e) => setConfirmed(e.target.checked)}
                          />
                          {t(m.confirm)}{' '}
                          {(corrected > 0 || warnings > 0) &&
                            t(m.confirmChanges)}
                        </label>
                      ) : (
                        <Alert>{t(m.noEligible)}</Alert>
                      )}
                      <div className="flex flex-wrap justify-end gap-3">
                        <Button disabled={!!editing} onClick={() => go(1)}>
                          {t(m.back)}
                        </Button>
                        <Button
                          buttonType="primary"
                          disabled={
                            !!editing ||
                            (!dirty && (!confirmed || !report.eligible))
                          }
                          onClick={() => submit(selectedSource, !dirty)}
                        >
                          {busy
                            ? t(m.busy)
                            : dirty
                              ? t(m.refresh)
                              : t(m.apply, { count: report.eligible })}
                        </Button>
                      </div>
                    </div>
                  </>
                )}
              </>
            )}
          </>
        )}
      </fieldset>
      {error && step !== 1 && !editing && (
        <div role="alert" className="mt-4">
          <Alert type="error" title={error} />
        </div>
      )}
    </section>
  );
};
export default SettingsOmbi;
