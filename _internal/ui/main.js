// Start the UI: load text and state, then render the shell.
import '@preact/signals';        // lets components re-render when a signal they read changes
import { render } from 'preact';
import { html } from './core/html.js';
import { start } from './core/app.js';
import { Shell } from './components/shell.js';
import { startTooltips } from './core/tooltip.js';
import { startSelects } from './core/selects.js';

await start();
startTooltips();
render(html`<${Shell} />`, document.getElementById('app'));
startSelects();
