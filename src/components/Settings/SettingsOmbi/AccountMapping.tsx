import Alert from '@app/components/Common/Alert';
import type { OmbiReport } from '@server/lib/ombi/import';
import { useIntl } from 'react-intl';
import m from './messages';

interface AccountMappingProps {
  accounts: OmbiReport['users'];
  requesters: OmbiReport['owners'];
  counts: Map<string, number>;
  total: number;
  users: Record<string, number>;
  setUsers: (users: Record<string, number>) => void;
}

const AccountMapping = ({
  accounts,
  requesters,
  counts,
  total,
  users,
  setUsers,
}: AccountMappingProps) => {
  const { formatMessage: t } = useIntl();
  const assigned = new Map<number, number>();
  for (const id of Object.values(users)) {
    assigned.set(id, (assigned.get(id) ?? 0) + 1);
  }

  return (
    <>
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2
            id="ombi-accounts"
            tabIndex={-1}
            className="scroll-mt-20 text-lg font-semibold outline-none"
          >
            {t(m.match)}
          </h2>
          <span role="status" className="text-sm text-gray-300">
            {t(m.mapped, {
              mapped: Object.keys(users).length,
              total,
            })}
          </span>
        </div>
        <p className="description">{t(m.instructions)}</p>
      </div>
      {!total && <Alert type="info">{t(m.noOwners)}</Alert>}
      <div className="divide-y divide-gray-700">
        {requesters.map((owner) => {
          const provider =
            [
              t(m.system),
              t(m.local),
              'Plex',
              'Emby',
              'Emby Connect',
              'Jellyfin',
            ][owner.provider] ?? t(m.unknown);
          const shared = (assigned.get(users[owner.id]) ?? 0) > 1;
          return (
            <div
              key={owner.id}
              className="grid items-center gap-2 py-4 sm:grid-cols-3 sm:gap-4"
            >
              <div className="min-w-0 break-words">
                <span className="font-medium">
                  {owner.name || t(m.unknown)}
                </span>{' '}
                <span className="text-sm text-gray-400">
                  · {provider} ·{' '}
                  {t(m.requests, { count: counts.get(owner.id) })}
                </span>
                <div className="text-xs text-gray-400">
                  {t(m.ownerId, { id: owner.id })}
                </div>
              </div>
              <div className="min-w-0 sm:col-span-2">
                <div className="max-w-xl">
                  <select
                    aria-label={t(m.target, {
                      name: owner.name || t(m.unknown),
                      provider,
                      id: owner.id,
                    })}
                    value={users[owner.id] ?? ''}
                    onChange={(e) => {
                      const next = { ...users };
                      if (e.target.value)
                        next[owner.id] = Number(e.target.value);
                      else delete next[owner.id];
                      setUsers(next);
                    }}
                  >
                    <option value="">{t(m.skip)}</option>
                    {accounts.map((account) => (
                      <option key={account.id} value={account.id}>
                        {owner.candidates.includes(account.id)
                          ? t(m.suggested) + ' · '
                          : ''}
                        {account.name} · {account.type} #{account.id}
                      </option>
                    ))}
                  </select>
                  {owner.candidates.length > 1 && (
                    <div className="mt-1 text-xs text-yellow-300">
                      {t(m.collision)}
                    </div>
                  )}
                  {owner.candidates.length === 1 && !users[owner.id] && (
                    <button
                      type="button"
                      className="mt-1 py-1 text-left text-sm font-medium text-indigo-300 hover:underline"
                      onClick={() =>
                        setUsers({ ...users, [owner.id]: owner.candidates[0] })
                      }
                    >
                      {t(m.choose, {
                        name:
                          accounts.find(
                            (account) => account.id === owner.candidates[0]
                          )?.name || t(m.unknown),
                        id: owner.candidates[0],
                      })}
                    </button>
                  )}
                  {shared && (
                    <div className="mt-1 text-xs text-yellow-300">
                      {t(m.shared)}
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
};

export default AccountMapping;
