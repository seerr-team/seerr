import SearchByNameModal from '@app/components/RequestModal/SearchByNameModal';
import SeasonOverrideModal from '@app/components/RequestModal/SeasonOverrideModal';
import defineMessages from '@app/utils/defineMessages';
import { Transition } from '@headlessui/react';
import { useState } from 'react';
import { useIntl } from 'react-intl';

const messages = defineMessages('components.RequestModal.SeasonOverrideFlow', {
  confirmseries: 'Confirm Series',
});

interface SeasonOverrideFlowProps {
  show: boolean;
  requestId: number;
  tmdbId: number;
  numberingTvdbId?: number | null;
  seasonNumbers: number[];
  subTitle: string;
  backdrop?: string;
  onComplete: () => void;
  onCancel: () => void;
}

const SeasonOverrideFlow = ({
  show,
  requestId,
  tmdbId,
  numberingTvdbId,
  seasonNumbers,
  subTitle,
  backdrop,
  onComplete,
  onCancel,
}: SeasonOverrideFlowProps) => {
  const intl = useIntl();
  const [tvdbId, setTvdbId] = useState<number | undefined>(undefined);

  return (
    <Transition
      as="div"
      enter="transition-opacity duration-300"
      enterFrom="opacity-0"
      enterTo="opacity-100"
      leave="transition-opacity duration-300"
      leaveFrom="opacity-100"
      leaveTo="opacity-0"
      show={show}
      afterLeave={() => setTvdbId(undefined)}
    >
      {tvdbId === undefined ? (
        // picking a result only calls setTvdbId, which swaps in the picker
        <SearchByNameModal
          tvdbId={tvdbId}
          setTvdbId={setTvdbId}
          closeModal={onCancel}
          onCancel={onCancel}
          modalTitle={intl.formatMessage(messages.confirmseries)}
          modalSubTitle={subTitle}
          tmdbId={tmdbId}
          backdrop={backdrop}
        />
      ) : (
        <SeasonOverrideModal
          requestId={requestId}
          tvdbId={tvdbId}
          numberingTvdbId={numberingTvdbId}
          seasonNumbers={seasonNumbers}
          onComplete={onComplete}
          onCancel={onCancel}
        />
      )}
    </Transition>
  );
};

export default SeasonOverrideFlow;
