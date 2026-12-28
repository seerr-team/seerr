import LoadingSpinner from '@app/components/Common/LoadingSpinner';
import PageTitle from '@app/components/Common/PageTitle';
import RoutingRulesetList from '@app/components/Settings/RoutingRuleset/RoutingRulesetList';
import globalMessages from '@app/i18n/globalMessages';
import defineMessages from '@app/utils/defineMessages';
import type { RadarrSettings, SonarrSettings } from '@server/lib/settings';
import { useIntl } from 'react-intl';
import useSWR from 'swr';

const messages = defineMessages('components.Settings.SettingsRouting', {
  routing: 'Routing',
});

const SettingsRouting = () => {
  const intl = useIntl();
  const { data: radarrData } = useSWR<RadarrSettings[]>(
    '/api/v1/settings/radarr'
  );
  const { data: sonarrData } = useSWR<SonarrSettings[]>(
    '/api/v1/settings/sonarr'
  );

  const loading = !radarrData || !sonarrData;

  return (
    <>
      <PageTitle
        title={[
          intl.formatMessage(messages.routing),
          intl.formatMessage(globalMessages.settings),
        ]}
      />
      {loading ? (
        <LoadingSpinner />
      ) : (
        <RoutingRulesetList
          radarrServices={radarrData ?? []}
          sonarrServices={sonarrData ?? []}
        />
      )}
    </>
  );
};

export default SettingsRouting;
