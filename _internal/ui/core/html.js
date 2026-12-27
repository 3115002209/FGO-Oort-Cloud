// Components are written as html`...` templates (htm): JSX without a build step.
import { h } from 'preact';
import htm from 'htm';

export const html = htm.bind(h);
