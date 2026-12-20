import Button from '@app/components/Common/Button';
import { MediaType } from '@server/constants/media';
import type { OmbiReport } from '@server/lib/ombi/import';
import { useEffect, useRef, useState } from 'react';
import { useIntl } from 'react-intl';
import m from './messages';

type Row = OmbiReport['rows'][number];
export const rowId = (row: Row) =>
  `ombi-${row.key}-${row.is4k ? '4k' : 'standard'}`;

export function CheckTitle({ type, id }: { type: MediaType; id: number }) {
  const { formatMessage: t } = useIntl();
  return (
    <a
      className="mt-1 inline-block text-sm text-indigo-300 underline hover:text-white"
      href={`https://www.themoviedb.org/${type}/${id}`}
      target="_blank"
      rel="noopener noreferrer"
      referrerPolicy="no-referrer"
    >
      {t(m.checkTitle, { id: String(id) })}
    </a>
  );
}

interface Props {
  row: Row;
  onSave: (id?: number) => void;
  onCancel: () => void;
  error: string;
}

const Correction = ({ row, onSave, onCancel, error }: Props) => {
  const { formatMessage: t } = useIntl();
  const input = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(
    row.tmdb && row.tmdb > 0 ? String(row.tmdb) : ''
  );
  const [verified, setVerified] = useState(false);
  const valid = /^[1-9]\d*$/.test(value) && Number(value) <= 2147483647;
  const title = (row.title || t(m.untitled)) + (row.is4k ? ' · 4K' : '');
  useEffect(() => {
    input.current?.focus();
  }, []);
  return (
    <div className="col-span-2 mt-3 space-y-3 rounded-md bg-gray-800 p-4">
      <label className="block max-w-xl text-sm">
        {t(m.override, { title, key: row.key })}
        <input
          ref={input}
          className="mt-1 font-normal text-white"
          type="text"
          inputMode="numeric"
          autoComplete="off"
          maxLength={10}
          value={value}
          aria-invalid={!!value && !valid}
          aria-describedby="ombi-id-help"
          onChange={(e) => {
            setVerified(false);
            setValue(e.target.value);
          }}
        />
      </label>
      <div id="ombi-id-help" aria-live="polite">
        {value && !valid && <p className="text-red-300">{t(m.invalidId)}</p>}
        <p className="text-gray-300">
          {t(m.unverified)} {row.type === MediaType.MOVIE && t(m.variants)}
        </p>
      </div>
      {valid && (
        <>
          <CheckTitle type={row.type} id={Number(value)} />
          <label className="flex cursor-pointer items-start gap-3 break-words text-sm font-medium text-gray-200">
            <input
              type="checkbox"
              checked={verified}
              onChange={(e) => setVerified(e.target.checked)}
            />
            {t(m.verifyId, {
              id: value,
              title,
              type: t(row.type === MediaType.MOVIE ? m.film : m.series),
            })}
          </label>
        </>
      )}
      {error && (
        <p role="alert" className="text-red-300">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        <Button
          buttonType="primary"
          disabled={!valid || !verified}
          onClick={() => onSave(Number(value))}
        >
          {t(m.refresh)}
        </Button>
        {row.originalTmdb !== undefined && (
          <Button onClick={() => onSave()}>{t(m.undo)}</Button>
        )}
        <Button onClick={onCancel}>{t(m.cancel)}</Button>
      </div>
    </div>
  );
};
export default Correction;
