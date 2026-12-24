import '@fontsource-variable/golos-text/wght.css';
import './style.css';
import { App } from './app/App';

const root = document.getElementById('app')!;
let app: App | undefined;
try {
    app = new App(root);
    void app.start(`${import.meta.env.BASE_URL}Flag.svg`);
    // Lets the console and automated checks drive the scene during development.
    if (import.meta.env.DEV) Object.assign(window, { app });
} catch (error) {
    console.error(error);
    const toast = root.querySelector('.toast')!;
    toast.textContent = error instanceof Error ? error.message : String(error);
    toast.classList.add('visible', 'error');
}
if (import.meta.hot) import.meta.hot.dispose(() => app?.dispose());
