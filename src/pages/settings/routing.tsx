import SettingsLayout from '@app/components/Settings/SettingsLayout';
import SettingsRouting from '@app/components/Settings/SettingsRouting';
import useRouteGuard from '@app/hooks/useRouteGuard';
import { Permission } from '@app/hooks/useUser';
import type { NextPage } from 'next';

const RoutingSettingsPage: NextPage = () => {
  useRouteGuard(Permission.ADMIN);
  return (
    <SettingsLayout>
      <SettingsRouting />
    </SettingsLayout>
  );
};

export default RoutingSettingsPage;
