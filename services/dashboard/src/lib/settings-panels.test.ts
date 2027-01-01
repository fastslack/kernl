import { describe, expect, it } from 'bun:test';
import { get } from 'svelte/store';
import { extSettingsPanels, placePanels, setExtSettingsPanels } from './settings-panels.js';

const panel = { slug: 'acme', title: 'Acme', icon: '', entry: 'entry.js', version: '1.0.0', export: 'mountSettings' };

describe('settings panels', () => {
	it('keeps the well-formed ones and survives an older kernel that lists none', () => {
		setExtSettingsPanels([panel, null, { slug: 'x' }, { ...panel, title: null }]);
		expect(get(extSettingsPanels)).toEqual([panel]);
		setExtSettingsPanels(undefined);
		expect(get(extSettingsPanels)).toEqual([]);
	});
	it('a panel gets its own section, or joins the one its extension already has', () => {
		expect(placePanels([panel], [])).toEqual([{ ...panel, section: 'ext-acme', own: true }]);
		expect(placePanels([panel], [{ extension: 'acme', id: 'shop' }])).toEqual([{ ...panel, section: 'ext-shop', own: false }]);
	});
});
