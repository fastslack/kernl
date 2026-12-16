<script lang="ts">
	import { t, type Translate } from '$lib/i18n/index.js';

	export let onAction: (id: string) => void;
	/** Number of entries the F-keys would act on; gates the destructive ones. */
	export let targetCount = 0;
	/** True when the cursor sits on a file (View/Edit only make sense then). */
	export let hasFileCursor = false;
	/** True when any entry is under the cursor — rename works on dirs too. */
	export let hasCursor = false;
	/** False when the active pane's directory is read-only. */
	export let activeWritable = true;
	/** False when the *other* pane — the copy/move destination — is read-only. */
	export let passiveWritable = true;
	/** True when the active pane is the local provider (sending needs a local file). */
	export let activeLocal = true;

	interface Action {
		key: string;
		id: string;
		/** Dictionary key of the label, resolved at render so it follows the language. */
		label: string;
		/** Marks the action as destructive so it reads red. */
		danger?: boolean;
		/** Disabled when there is nothing to act on. */
		needsTarget?: boolean;
		/** Disabled unless the cursor is on a file. */
		needsFile?: boolean;
		/** Disabled unless some entry is under the cursor. */
		needsCursor?: boolean;
		/** Writes into the active pane — blocked when it is read-only. */
		writesHere?: boolean;
		/** Writes into the other pane — blocked when *that* one is read-only. */
		writesThere?: boolean;
		/** Disabled unless the active pane is the local provider. */
		localOnly?: boolean;
	}

	const actions: Action[] = [
		{ key: 'F2', id: 'rename', label: 'commander.ops.rename', needsCursor: true, writesHere: true },
		{ key: 'F3', id: 'view', label: 'commander.ops.view', needsFile: true },
		{ key: 'F4', id: 'edit', label: 'action.edit', needsFile: true, writesHere: true },
		{ key: 'F5', id: 'copy', label: 'commander.ops.copy', needsTarget: true, writesThere: true },
		// Move deletes from the source too, so it needs both sides writable.
		{ key: 'F6', id: 'move', label: 'commander.ops.move', needsTarget: true, writesHere: true, writesThere: true },
		{ key: 'F7', id: 'mkdir', label: 'commander.ops.mkdir', writesHere: true },
		{ key: 'F8', id: 'delete', label: 'action.delete', danger: true, needsTarget: true, writesHere: true },
		{ key: '⌃B', id: 'bookmark', label: 'commander.ops.bookmark' },
		{ key: '⌃S', id: 'share', label: 'share.from_files', needsFile: true, localOnly: true },
		{ key: '⌃T', id: 'new-tab', label: 'commander.ops.new_tab' },
		{ key: '⌃R', id: 'remotes', label: 'commander.ops.remotes' },
		{ key: '⌃H', id: 'history', label: 'commander.ops.history' },
		{ key: ':', id: 'cmd', label: 'commander.ops.cmd' }
	];

	function disabled(a: Action): boolean {
		if (a.localOnly && !activeLocal) return true;
		if (a.writesHere && !activeWritable) return true;
		if (a.writesThere && !passiveWritable) return true;
		if (a.needsFile) return !hasFileCursor;
		if (a.needsCursor) return !hasCursor;
		if (a.needsTarget) return targetCount === 0;
		return false;
	}

	function hint(a: Action, tr: Translate): string {
		const action = tr(a.label);
		// Read-only reasons come first: they explain a block the user cannot
		// resolve by selecting something, which every other hint implies.
		if (a.localOnly && !activeLocal) return tr('commander.ops.hint.local', { action });
		if (a.writesHere && !activeWritable) return tr('commander.ops.hint.ro_here', { action });
		if (a.writesThere && !passiveWritable) return tr('commander.ops.hint.ro_there', { action });
		if (a.needsFile && !hasFileCursor) return tr('commander.ops.hint.need_file', { action });
		if (a.needsCursor && !hasCursor) return tr('commander.ops.hint.no_cursor', { action });
		if (a.needsTarget && targetCount === 0) return tr('commander.ops.hint.nothing', { action });
		if (a.needsTarget) {
			return tr(`commander.ops.${a.id}.n.${targetCount === 1 ? 'one' : 'other'}`, { n: targetCount });
		}
		return action;
	}
</script>

<div class="cmd-opsbar" role="toolbar" aria-label={$t('commander.ops.aria')}>
	{#each actions as a (a.id)}
		<button
			class="fkey"
			class:danger={a.danger}
			disabled={disabled(a)}
			aria-label={hint(a, $t)}
			title={hint(a, $t)}
			on:click={() => onAction(a.id)}
		>
			<kbd class="key">{a.key}</kbd>
			<span class="label">{$t(a.label)}</span>
		</button>
	{/each}
</div>
