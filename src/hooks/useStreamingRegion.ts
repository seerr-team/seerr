import useSettings from '@app/hooks/useSettings';
import { useUser } from '@app/hooks/useUser';

/**
 * Returns the streaming region that applies to the current user:
 *
 * - their own setting if they have one
 * - the server default if set
 * - 'US' otherwise
 */
const useStreamingRegion = (): string => {
  const { user } = useUser();
  const { currentSettings } = useSettings();

  return (
    user?.settings?.streamingRegion || currentSettings.streamingRegion || 'US'
  );
};

export default useStreamingRegion;
