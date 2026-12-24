import { download } from '../render/Export';
import { colorOf } from '../ui/accent';
import { ImageInput, baseName, loadImage } from '../ui/ImageInput';
import { Panel } from '../ui/Panel';
import { defaultSettings, loadSettings, saveSettings, type Settings } from './Settings';
import { Studio, type Part } from './Studio';

/** Connects the scene, the interface, files and saved settings. */
export class App {
    readonly settings: Settings = loadSettings();
    readonly studio: Studio;
    private readonly root: HTMLElement;
    private readonly stage: HTMLElement;
    private readonly toast: HTMLElement;
    private readonly input: ImageInput;
    private readonly panel: Panel;
    private imageName = 'flag';
    private saveTimer = 0;
    private toastTimer = 0;
    private loading = 0;

    constructor(root: HTMLElement) {
        this.root = root;
        this.stage = root.querySelector('#stage')!;
        this.toast = root.querySelector('.toast')!;
        this.studio = new Studio(this.stage.querySelector('canvas')!, this.settings);
        this.input = new ImageInput(root, (file, name) => void this.openImage(file, name));
        this.panel = new Panel(root.querySelector('#panel')!, this.settings, {
            pick: () => this.input.open(),
            newFolds: () => this.newFolds(),
            reset: () => this.reset(),
            save: () => void this.save(),
            copy: () => void this.copy(),
            changed: part => this.changed(part),
        });
        const hint = this.stage.querySelector<HTMLElement>('.hint')!;
        this.stage.addEventListener('pointerdown', () => hint.classList.add('done'), { once: true });
        this.paint();
    }

    async start(image: string) {
        await this.openImage(image, 'Flag.svg', true);
        this.studio.start();
    }

    private changed(part: Part | 'output') {
        if (part !== 'output') this.studio.apply(part);
        this.paint();
        clearTimeout(this.saveTimer);
        this.saveTimer = window.setTimeout(() => saveSettings(this.settings), 300);
    }

    /** The backdrop decides the theme of the whole window. */
    private paint() {
        const { backdrop } = this.settings.view;
        this.stage.dataset.backdrop = backdrop;
        document.documentElement.dataset.theme = backdrop === 'dark' ? 'dark' : 'light';
    }

    private newFolds() {
        const { shape } = this.settings;
        let seed = shape.seed;
        while (seed === shape.seed) seed = 1 + Math.floor(Math.random() * 998);
        shape.seed = seed;
        this.studio.ruffle();
        this.changed('shape');
    }

    private reset() {
        const fresh = defaultSettings();
        for (const key of Object.keys(fresh) as (keyof Settings)[]) Object.assign(this.settings[key], fresh[key]);
        this.panel.sync();
        this.changed('shape'); this.studio.apply('fringe');
        this.studio.resetView();
        this.say('Исходные настройки возвращены');
    }

    private async openImage(source: Blob | string, name: string, quiet = false) {
        const id = ++this.loading;
        try {
            const image = await loadImage(source, name, this.studio.renderer.maxTexture);
            if (id !== this.loading) { image.dispose(); return; }
            this.imageName = baseName(name);
            this.studio.setImage(image);
            this.panel.showImage(image.source as CanvasImageSource, image.width, image.height, name);
            // The interface takes its colour from the flag.
            const accent = colorOf(image.source as CanvasImageSource), style = document.documentElement.style;
            if (accent) { style.setProperty('--accent', accent.color); style.setProperty('--on-accent', accent.text === 'dark' ? '#111' : '#fff'); }
            else { style.removeProperty('--accent'); style.removeProperty('--on-accent'); }
        } catch (error) {
            console.error(error);
            if (id === this.loading) this.say(quiet ? 'Не удалось открыть флаг по умолчанию. Загрузите свою картинку.' : `Не удалось открыть «${name}». Подойдут PNG, JPEG, WebP и SVG.`, true);
        }
    }

    private async photograph(shadow: Settings['output']['shadow']) {
        this.panel.progress(0);
        // Let the button show its new state before the graphics card gets busy.
        await new Promise(r => setTimeout(r, 30));
        try { return await this.studio.photograph(this.settings.output.size, shadow, share => this.panel.progress(share)); }
        finally { this.panel.progress(null); }
    }

    private async save() {
        try {
            const shot = await this.photograph(this.settings.output.shadow);
            if (!shot) return;
            const name = `${this.imageName}_${shot.width}x${shot.height}`;
            download(shot.image, `${name}.png`);
            if (shot.shade) download(shot.shade, `${name}_shadow.png`);
            this.say(shot.shade ? `Сохранено: ${name}.png и отдельная тень` : `Сохранено: ${name}.png`);
        } catch (error) { console.error(error); this.say(`Не удалось сохранить: ${(error as Error).message}. Попробуйте размер поменьше.`, true); }
    }

    private async copy() {
        try {
            // The clipboard must be asked while the click is fresh; the picture may arrive later.
            const image = this.photograph(this.settings.output.shadow === 'with' ? 'with' : 'none').then(shot => {
                if (!shot) throw new Error('уже идёт сохранение');
                return shot.image;
            });
            await navigator.clipboard.write([new ClipboardItem({ 'image/png': image })]);
            this.say('PNG скопирован, можно вставлять в Photoshop');
        } catch (error) { console.error(error); this.say('Браузер не дал скопировать картинку. Сохраните PNG файлом.', true); }
    }

    private say(message: string, error = false) {
        clearTimeout(this.toastTimer);
        this.toast.textContent = message;
        this.toast.classList.toggle('error', error);
        this.toast.classList.add('visible');
        this.toastTimer = window.setTimeout(() => this.toast.classList.remove('visible'), error ? 7000 : 3200);
    }

    dispose() { this.studio.dispose(); this.input.dispose(); this.root.querySelector('#panel')?.replaceChildren(); }
}
