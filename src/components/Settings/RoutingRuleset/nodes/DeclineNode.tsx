import defineMessages from '@app/utils/defineMessages';
import { TrashIcon } from '@heroicons/react/24/solid';
import { Handle, Position, useReactFlow } from '@xyflow/react';
import { useIntl } from 'react-intl';

const messages = defineMessages(
  'components.Settings.RoutingRuleset.DeclineNode',
  {
    autoDecline: 'Auto Decline',
    declineDescription:
      'Requests reaching this node will be automatically declined.',
  }
);

interface DeclineNodeProps {
  id: string;
}

const DeclineNode = ({ id }: DeclineNodeProps) => {
  const intl = useIntl();
  const { setNodes } = useReactFlow();

  const deleteNode = () => {
    setNodes((nodes) => nodes.filter((node) => node.id !== id));
  };

  return (
    <div className="min-w-[180px] rounded-lg border-2 border-red-500 bg-gray-800 shadow-lg">
      <Handle
        type="target"
        position={Position.Top}
        className="!h-3 !w-3 !border-2 !border-red-400 !bg-red-600"
      />
      <div className="flex items-center justify-between border-b border-gray-600 px-3 py-1.5">
        <span className="text-xs font-semibold uppercase tracking-wide text-red-300">
          {intl.formatMessage(messages.autoDecline)}
        </span>
        <button
          onClick={deleteNode}
          className="text-gray-400 transition hover:text-red-400"
        >
          <TrashIcon className="h-3.5 w-3.5" />
        </button>
      </div>
      <div className="bg-red-900/50 px-3 py-3 text-center text-xs text-red-200">
        {intl.formatMessage(messages.declineDescription)}
      </div>
    </div>
  );
};

export default DeclineNode;
