import type { Settings } from '../app/Settings';
import { defaultSettings } from '../app/Settings';
import type { Part } from '../app/Studio';
import { LIGHT_PRESETS, warmthToKelvin, type PresetId } from '../render/Lighting';
import { choice, lightBall, slider, toggle, type Control } from './controls';
import { h, icon } from './dom';

export interface PanelActions {
    pick(): void;
    newFolds(): void;
    reset(): void;
    save(): void;
    copy(): void;
    changed(part: Part | 'output'): void;
}

const percent = (v: number) => `${Math.round(v * 100)}%`;
const TABS = [['shape', 'Форма'], ['fringe', 'Бахрома'], ['light', 'Свет'], ['style', 'Стиль']] as const;
type Tab = typeof TABS[number][0];

/** The whole interface beside the picture: the flag, four short tabs and saving. */
export class Panel {
    private readonly controls: Control[] = [];
    private readonly tabs = new Map<Tab, { button: HTMLButtonElement; page: HTMLElement }>();
    private readonly thumb = h('canvas', { class: 'thumb', width: 144, height: 96, 'aria-hidden': 'true' });
    private readonly name = h('span', { class: 'flag-name' });
    private readonly save: HTMLButtonElement;
    private readonly copy: HTMLButtonElement;
    private readonly saveLabel = h('span', {}, 'Сохранить PNG');
    private readonly extras: { style: 'real' | 'anime'; element: HTMLElement }[] = [];
    private readonly settings: Settings;

    constructor(host: HTMLElement, settings: Settings, actions: PanelActions) {
        const s = this.settings = settings, d = defaultSettings();
        const changed = (part: Part | 'output') => () => { this.sync(); actions.changed(part); };
        const add = <T extends Control>(control: T) => { this.controls.push(control); return control.element; };
        const bar = (label: string, target: object, key: string, fallback: number, part: Part, min: number, max: number, step: number, format: (v: number) => string, track?: string) =>
            add(slider(target as Record<string, number>, key, label, { min, max, step, reset: fallback, format, track }, () => actions.changed(part)));

        const head = h('header', { class: 'head' }, h('h1', {}, 'Standard Engine'),
            h('button', { type: 'button', class: 'plain', title: 'Вернуть исходные настройки', 'aria-label': 'Вернуть исходные настройки', click: () => actions.reset() }, icon('reset')),
            h('a', { class: 'plain', href: 'https://github.com/SmollaL1st/StandardEngine', target: '_blank', rel: 'noreferrer', title: 'Исходный код на GitHub', 'aria-label': 'Исходный код на GitHub' }, icon('code')));
        const flag = h('button', { type: 'button', class: 'flag', click: () => actions.pick() }, this.thumb,
            h('span', { class: 'flag-text' }, this.name, h('span', { class: 'flag-action' }, 'Заменить картинку')));

        const shape = this.page('shape',
            h('button', { type: 'button', class: 'wide', click: () => actions.newFolds() }, icon('shuffle'), 'Новые складки'),
            bar('Ширина купола', s.shape, 'width', d.shape.width, 'shape', 0, 1, 0.01, percent),
            bar('Складки', s.shape, 'folds', d.shape.folds, 'shape', 0, 1, 0.01, percent),
            bar('Ветер', s.shape, 'wind', 0, 'view', 0, 1, 0.01, v => v ? percent(v) : 'нет'),
            add(toggle(s.flag, 'mirror', 'Отзеркалить флаг', changed('surface'))),
            add(toggle(s.flag, 'flipImage', 'Отразить рисунок', changed('surface'))));
        const fringe = this.page('fringe',
            add(choice(s.fringe, 'color', 'Цвет бахромы и стойки', [['gold', 'Золото'], ['silver', 'Серебро'], ['none', 'Нет']], changed('fringe'), 'swatches')),
            bar('Длина', s.fringe, 'length', d.fringe.length, 'fringe', 1.5, 10, 0.1, v => `${v.toFixed(1).replace('.', ',')} см`),
            bar('Нитей на 10 см', s.fringe, 'density', d.fringe.density, 'fringe', 30, 180, 5, v => String(v)),
            add(toggle(s.fringe, 'cord', 'Шнур с кистями', changed('fringe'))));

        const preset = choice(s.light, 'preset', 'Готовый свет', (Object.keys(LIGHT_PRESETS) as PresetId[]).map(id => [id, LIGHT_PRESETS[id].label] as [PresetId, string]), () => {
            Object.assign(s.light, LIGHT_PRESETS[s.light.preset].main); changed('light')();
        }, 'stack');
        const light = this.page('light',
            h('div', { class: 'light' }, add(lightBall(s.light, () => actions.changed('light'))), add(preset)),
            bar('Яркость', s.light, 'brightness', 1, 'light', 0.2, 2.2, 0.01, percent),
            bar('Теплота', s.light, 'warmth', 0, 'light', -1, 1, 0.02, v => `${Math.round(warmthToKelvin(v) / 100) * 100} K`, 'bar-warmth'),
            bar('Мягкость теней', s.light, 'softness', 0.5, 'light', 0, 1, 0.01, percent));

        const gloss = bar('Блеск ткани', s.flag, 'gloss', d.flag.gloss, 'surface', 0, 1, 0.01, percent);
        const line = bar('Толщина контура', s.view, 'line', d.view.line, 'view', 0.5, 5, 0.1, v => v.toFixed(1).replace('.', ','));
        this.extras.push({ style: 'real', element: gloss }, { style: 'anime', element: line });
        const style = this.page('style',
            add(choice(s.view, 'style', 'Рисовать как', [['real', 'Реализм'], ['anime', 'Аниме']], changed('view'))), gloss, line,
            add(choice(s.view, 'backdrop', 'Фон в окне (в PNG не попадает)', [['light', 'Светлый'], ['dark', 'Тёмный'], ['checker', 'Прозрачный']], changed('view'))));

        const list = h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Настройки флага' }, ...TABS.map(([id, label]) => {
            const button = h('button', { type: 'button', role: 'tab', id: `tab-${id}`, 'aria-controls': `page-${id}`, click: () => this.open(id) }, label);
            this.tabs.set(id, { button, page: { shape, fringe, light, style }[id] });
            return button;
        }));
        list.addEventListener('keydown', event => {
            const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
            if (!step) return;
            const at = TABS.findIndex(([id]) => this.tabs.get(id)!.button === document.activeElement), next = TABS[(at + step + TABS.length) % TABS.length][0];
            this.open(next); this.tabs.get(next)!.button.focus(); event.preventDefault();
        });

        this.save = h('button', { type: 'button', class: 'primary', click: () => actions.save() }, this.saveLabel);
        this.copy = h('button', { type: 'button', class: 'square', title: 'Копировать PNG в буфер', 'aria-label': 'Копировать PNG в буфер', click: () => actions.copy() }, icon('copy'));
        const output = h('footer', { class: 'output' },
            add(choice(s.output, 'size', 'PNG без фона, длинная сторона', [[2048, '2048'], [4096, '4096'], [8192, '8192']], changed('output'))),
            add(choice(s.output, 'shadow', 'Тень на полу', [['none', 'Нет'], ['with', 'С флагом'], ['separate', 'Отдельно']], changed('output'))),
            h('div', { class: 'row' }, this.save, this.copy));

        host.replaceChildren(head, flag, list, h('div', { class: 'pages' }, shape, fringe, light, style), output);
        this.open('shape');
        this.sync();
    }

    private page(id: Tab, ...children: HTMLElement[]) {
        return h('section', { class: 'page', id: `page-${id}`, role: 'tabpanel', 'aria-labelledby': `tab-${id}` }, ...children);
    }

    private open(id: Tab) {
        for (const [key, { button, page }] of this.tabs) {
            const on = key === id;
            button.setAttribute('aria-selected', String(on)); button.tabIndex = on ? 0 : -1;
            page.hidden = !on;
        }
    }

    /** Shows the current settings in every control. */
    sync() {
        this.controls.forEach(c => c.sync());
        for (const extra of this.extras) extra.element.hidden = extra.style !== this.settings.view.style;
    }

    showImage(source: CanvasImageSource, width: number, height: number, name: string) {
        const ctx = this.thumb.getContext('2d')!, { width: w, height: h2 } = this.thumb, scale = Math.min(w / width, h2 / height);
        ctx.clearRect(0, 0, w, h2);
        ctx.drawImage(source, (w - width * scale) / 2, (h2 - height * scale) / 2, width * scale, height * scale);
        this.name.textContent = name;
    }

    /** `null` means idle; otherwise the share of the picture that is ready. */
    progress(share: number | null) {
        const busy = share !== null;
        this.save.disabled = this.copy.disabled = busy;
        this.save.style.setProperty('--done', String(share ?? 0));
        this.saveLabel.textContent = busy ? `Готовлю… ${Math.round(share * 100)}%` : 'Сохранить PNG';
    }
}
