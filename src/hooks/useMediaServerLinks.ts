import { isIOS } from '@app/hooks/useDeepLinks';
import type Media from '@server/entity/Media';
import type { MediaServerLink } from '@server/entity/Media';
import { useEffect, useState } from 'react';

/** Play links for the media servers configured next to the primary one */
const useMediaServerLinks = (media?: Media): MediaServerLink[] => {
  const [useAppLinks, setUseAppLinks] = useState(false);

  // The device is only known in the browser
  useEffect(() => setUseAppLinks(isIOS()), []);

  return (media?.mediaServerLinks ?? []).map((link) => ({
    ...link,
    url: (useAppLinks && link.iOSUrl) || link.url,
  }));
};

export default useMediaServerLinks;
