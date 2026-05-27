import './styles.css';
import { App } from './ui/app';

const root = document.getElementById('app');
if (!root) {
  throw new Error('#app root not found — index.html must mount the SPA there');
}
new App(root);
