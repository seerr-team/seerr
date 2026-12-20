import { MediaRequestStatus } from '@server/constants/media';
import { skipReasons } from '@server/constants/ombi';
import type { OmbiReport } from '@server/lib/ombi/import';
import type { ReactNode } from 'react';
import { useIntl } from 'react-intl';
import { CheckTitle, rowId } from './Correction';
import m from './messages';

const correctable = new Set<string>([
  skipReasons.missingId,
  skipReasons.ambiguous,
  skipReasons.conflict,
  skipReasons.correctionConflict,
]);
const skipLabels = Object.fromEntries(
  Object.entries(skipReasons).map(([code, text]) => [
    text,
    m[code as keyof typeof skipReasons],
  ])
);

interface RequestRowProps {
  row: OmbiReport['rows'][number];
  owner?: string | null;
  destination?: string;
  details?: string[];
  done: boolean;
  editing: string;
  onJump: (key: string) => void;
  onEdit: () => void;
  children: ReactNode;
}

const RequestRow = ({
  row: r,
  owner,
  destination,
  details,
  done,
  editing,
  onJump,
  onEdit,
  children,
}: RequestRowProps) => {
  const { formatMessage: t, formatDate } = useIntl();
  const source =
    r.sourceStatus === 'denied'
      ? m.declined
      : r.sourceStatus === 'approved'
        ? m.approved
        : r.sourceStatus === 'available'
          ? m.available
          : m.pending;
  return (
    <div
      id={rowId(r)}
      tabIndex={-1}
      className="grid min-w-0 scroll-mt-20 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2 py-4 text-sm focus:outline-none focus:ring-1 focus:ring-inset focus:ring-indigo-400"
    >
      <div className="break-words font-semibold">
        {r.title || t(m.untitled)} {r.is4k && ' · 4K'}
      </div>
      <div className="col-span-2 break-words">
        <div className="text-gray-400">
          {r.key} ·{' '}
          {r.originalTmdb !== undefined
            ? t(m.correctionLabel, {
                from:
                  r.originalTmdb && r.originalTmdb > 0
                    ? String(r.originalTmdb)
                    : '—',
                to: String(r.tmdb),
              })
            : r.tmdb && r.tmdb > 0
              ? 'TMDB ' + r.tmdb
              : t(m.noTmdb)}{' '}
          ·{' '}
          {Number.isNaN(Date.parse(r.date))
            ? r.date
            : formatDate(r.date, {
                dateStyle: 'medium',
                timeStyle: 'short',
                timeZone: 'UTC',
              }) + ' UTC'}
        </div>
        <div>
          {owner || t(m.unknown)} {r.user && '(' + r.user + ')'} →{' '}
          {r.target ? destination + ' #' + r.target : '—'}
        </div>
        {r.seasons.length > 0 && (
          <div className="text-gray-300">
            {t(m.seasons)} {r.seasons.join(', ')}
            <div className="text-xs text-gray-400">{details?.join(' · ')}</div>
          </div>
        )}
        <div
          className={
            r.skip
              ? 'text-yellow-300'
              : r.status === MediaRequestStatus.DECLINED
                ? 'text-red-400'
                : 'text-green-300'
          }
        >
          {r.skip
            ? t(skipLabels[r.skip])
            : r.status === MediaRequestStatus.DECLINED
              ? t(m.historyDenied)
              : t(m.historyOnly, { state: t(source) })}
        </div>
        {r.requestId && (
          <p className="text-gray-300">
            {t(m.requestId, { id: String(r.requestId) })}
          </p>
        )}
        {r.possibleDuplicateId && (
          <p className="text-yellow-300">
            {t(m.potential, {
              id: String(r.possibleDuplicateId),
            })}
          </p>
        )}
        {editing !== rowId(r) && r.originalTmdb !== undefined && r.tmdb && (
          <CheckTitle type={r.type} id={r.tmdb} />
        )}
        {editing !== rowId(r) && r.conflictingKey && (
          <button
            type="button"
            className="mt-1 block text-left text-indigo-300 underline"
            disabled={!!editing}
            onClick={() => {
              if (r.conflictingKey) onJump(r.conflictingKey);
            }}
          >
            {t(m.seeOther, { key: r.conflictingKey })}
          </button>
        )}
      </div>
      {!done &&
        (!r.skip ||
          correctable.has(r.skip) ||
          (r.target && r.originalTmdb !== undefined)) &&
        editing !== rowId(r) && (
          <button
            type="button"
            disabled={!!editing}
            className="col-start-2 row-start-1 max-w-36 justify-self-end text-right text-sm font-medium text-indigo-400 hover:underline disabled:opacity-50"
            aria-label={t(m.editLabel, {
              action: t(r.skip ? m.fix : m.change),
              title: (r.title || t(m.untitled)) + (r.is4k ? ' · 4K' : ''),
              key: r.key,
            })}
            onClick={onEdit}
          >
            {t(r.skip ? m.fix : m.change)}
          </button>
        )}
      {children}
    </div>
  );
};
export default RequestRow;
