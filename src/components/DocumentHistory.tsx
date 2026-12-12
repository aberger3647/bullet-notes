import { Redo2, Undo2 } from 'lucide-react';
import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useAppState } from '../hooks/useAppState';
import { downloadFile } from '../lib/downloadFile';
import { exportRecoveryOutline } from '../lib/exportOutline';

export function HistoryButtons({ compact = false }: { compact?: boolean }) {
  const { state, dispatch, mode } = useAppState();
  if (mode !== 'local') return null;
  const mac = navigator.platform.includes('Mac');
  const actions = [
    { type: 'UNDO', label: 'Undo', Icon: Undo2, enabled: !!state.textEdit || state.history.past.length > 0,
      keys: 'Control+Z Meta+Z', hint: mac ? '⌘Z' : 'Ctrl+Z' },
    { type: 'REDO', label: 'Redo', Icon: Redo2, enabled: state.history.future.length > 0,
      keys: 'Control+Shift+Z Meta+Shift+Z Control+Y', hint: mac ? '⌘⇧Z' : 'Ctrl+Shift+Z' },
  ] as const;

  return (
    <div role="group" aria-label="Edit history" className={compact ? 'flex shrink-0' : 'flex gap-2'}>
      {actions.map(({ type, label, Icon, enabled, keys, hint }) => (
        <Tooltip key={type}>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant={compact ? 'ghost' : 'outline'}
              size={compact ? 'icon' : 'sm'}
              className={compact ? undefined : 'flex-1'}
              disabled={!enabled}
              onMouseDown={event => event.preventDefault()}
              onClick={() => dispatch({ type })}
              aria-label={label}
              aria-keyshortcuts={keys}
            >
              <Icon className="size-4" aria-hidden />
              {!compact && label}
            </Button>
          </TooltipTrigger>
          <TooltipContent>{label} ({hint})</TooltipContent>
        </Tooltip>
      ))}
    </div>
  );
}

const saveMessages = {
  unverified: {
    message: 'Could not load the cloud copy. Reconnect and check for changes before saving your edits.',
    action: 'Check cloud copy',
    busy: 'Checking…',
  },
  recovered: {
    message: 'Recovered unsynced edits. Review them before replacing the cloud copy.',
    action: 'Replace cloud copy',
    busy: 'Saving…',
  },
  failed: {
    message: 'Cloud save failed. Check your connection and retry to save your latest edits.',
    action: 'Retry cloud save',
    busy: 'Saving…',
  },
};

function DownloadDraft() {
  const { state } = useAppState();
  const hint = useId();
  const [failed, setFailed] = useState(false);
  const download = () => {
    try {
      downloadFile('honeydew-draft.json', 'application/json', exportRecoveryOutline(state.tree));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  };
  return (
    <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
      <span id={hint} className="min-w-40 flex-1">
        Save all bullets, including hidden ones, as a JSON file. Add them back from Settings → Import.
      </span>
      <Button type="button" variant="outline" aria-describedby={hint} onClick={download}>
        Download draft
      </Button>
      {failed && (
        <span role="alert" className="w-full">
          Could not start the download. Keep this tab open, check your download settings and try again.
        </span>
      )}
    </div>
  );
}

function OpenCloudCopy({ open, saving }: { open: () => void; saving: boolean }) {
  const { state: { tree } } = useAppState();
  const [original] = useState(tree);
  const [confirmed, setConfirmed] = useState<typeof tree>();
  if (confirmed === tree) {
    return (
      <>
        <span role="alert" className="w-full">
          Your draft changed. Opening the cloud copy replaces these edits. Download them first or use Undo to get them back.
        </span>
        <Button type="button" variant="ghost" onClick={() => setConfirmed(undefined)}>Cancel</Button>
        <Button type="button" variant="outline" disabled={saving} onClick={open}>Confirm open cloud copy</Button>
      </>
    );
  }
  return (
    <Button type="button" variant="ghost" disabled={saving} onClick={() => tree === original ? open() : setConfirmed(tree)}>
      Open cloud copy
    </Button>
  );
}

export function SaveNotice() {
  const { mode, syncStatus, recovery } = useAppState();
  if (mode !== 'local') return null;
  const { backupStatus, retryBackup, issue, retrySave, saving, pending, openCloudCopy } = recovery;
  const offline = syncStatus === 'offline';

  return (
    <>
      {backupStatus !== 'saved' && (
        <div className="mb-2 flex flex-wrap items-center gap-2 rounded-lg bg-amber-500/10 px-3 py-2 text-sm">
          <span role="alert" className="min-w-40 flex-1">
            {backupStatus === 'tab'
              ? 'Local backup failed. This tab has a temporary copy. Keep it open until you retry.'
              : 'Local backup failed. Keep this tab open and export your draft before signing out or reloading.'}
          </span>
          <Button type="button" variant="outline" onClick={retryBackup}>Retry backup</Button>
        </div>
      )}
      {issue ? (
        <div className="mb-2 flex flex-wrap items-center gap-2 rounded-lg bg-amber-500/10 px-3 py-2 text-sm">
          <span role="status" aria-label="Cloud sync" className="min-w-40 flex-1">
            {saveMessages[issue].message}
          </span>
          {openCloudCopy && <OpenCloudCopy open={openCloudCopy} saving={saving} />}
          <Button type="button" variant="outline" disabled={saving} onClick={retrySave}>
            {saving ? saveMessages[issue].busy : saveMessages[issue].action}
          </Button>
        </div>
      ) : (
        <span role="status" aria-label="Cloud sync" className={offline ? 'mb-2 block text-sm' : 'sr-only'}>
          {offline ? 'Offline. Showing a local backup.' : pending ? 'Saving changes…' : 'Cloud copy up to date.'}
        </span>
      )}
      {(backupStatus !== 'saved' || issue || offline) && <DownloadDraft />}
    </>
  );
}
