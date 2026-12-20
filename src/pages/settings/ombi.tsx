import SettingsLayout from '@app/components/Settings/SettingsLayout';
import SettingsOmbi from '@app/components/Settings/SettingsOmbi';
import useRouteGuard from '@app/hooks/useRouteGuard';
import { Permission } from '@app/hooks/useUser';
import type { NextPage } from 'next';

const SettingsOmbiPage: NextPage = () => {
  useRouteGuard(Permission.ADMIN);
  return (
    <SettingsLayout>
      <SettingsOmbi />
    </SettingsLayout>
  );
};

export default SettingsOmbiPage;
