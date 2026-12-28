import defineMessages from '@app/utils/defineMessages';
import { Handle, Position } from '@xyflow/react';
import { useIntl } from 'react-intl';

const messages = defineMessages(
  'components.Settings.RoutingRuleset.StartNode',
  {
    incomingRequest: 'Incoming Request',
  }
);

const StartNode = () => {
  const intl = useIntl();

  return (
    <div className="rounded-lg border-2 border-green-500 bg-green-900/50 px-4 py-2 text-sm font-medium text-green-200 shadow-lg">
      <div className="flex items-center gap-2">
        <div className="h-2 w-2 rounded-full bg-green-400" />
        {intl.formatMessage(messages.incomingRequest)}
      </div>
      <Handle
        type="source"
        position={Position.Bottom}
        id="next"
        className="!h-3 !w-3 !border-2 !border-green-400 !bg-green-600"
      />
    </div>
  );
};

export default StartNode;
