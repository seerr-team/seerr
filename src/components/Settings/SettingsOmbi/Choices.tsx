import Button from '@app/components/Common/Button';
import { ombiFileLimit } from '@server/constants/ombi';
import { readChoices } from '@server/lib/ombi/choices';
import type { OmbiReport } from '@server/lib/ombi/import';
import { useRef, useState } from 'react';
import { useIntl } from 'react-intl';
import m from './messages';

type Mapping = NonNullable<ReturnType<typeof readChoices>>;

export function downloadJson(name: string, value: unknown) {
  const href = URL.createObjectURL(
    new Blob([JSON.stringify(value)], { type: 'application/json' })
  );
  const link = document.createElement('a');
  link.download = name;
  link.href = href;
  link.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

const Choices = ({
  report,
  mapping,
  onLoad,
  setBusy,
}: {
  report: OmbiReport;
  mapping: Mapping;
  setBusy?: (busy: boolean) => void;
  onLoad?: (mapping: Mapping) => void;
}) => {
  const { formatMessage: t } = useIntl();
  const input = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState('');
  async function load(file: File) {
    setBusy?.(true);
    try {
      if (file.size > ombiFileLimit) throw new Error();
      const choices = readChoices(JSON.parse(await file.text()), report);
      if (!choices) throw new Error();
      onLoad?.(choices);
      setMessage(
        t(m.restored, {
          accounts: Object.keys(choices.users).length,
          titles: Object.keys(choices.media).length,
        })
      );
    } catch {
      setMessage(t(m.invalidChoices));
    } finally {
      setBusy?.(false);
    }
  }
  return (
    <div className="space-y-2 text-sm text-gray-300">
      <div className="flex flex-wrap gap-3">
        {onLoad && (
          <>
            <Button onClick={() => input.current?.click()}>
              {t(m.restore)}
            </Button>
            <input
              ref={input}
              hidden
              type="file"
              accept=".json"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (file) void load(file);
              }}
            />
          </>
        )}
        <Button
          disabled={!Object.keys(mapping.users).length}
          onClick={() =>
            downloadJson('ombi-choices.json', {
              version: 1,
              fingerprint: report.mappingFingerprint,
              mapping,
            })
          }
        >
          {t(m.save)}
        </Button>
        {report.mode === 'applied' && (
          <Button
            onClick={() => downloadJson('ombi-results.json', report.rows)}
          >
            {t(m.resultsReport)}
          </Button>
        )}
      </div>
      <p className="text-xs text-gray-400">
        {t(report.mode === 'applied' ? m.reportHelp : m.savedHelp)}
      </p>
      {message && <p role="status">{message}</p>}
    </div>
  );
};
export default Choices;
