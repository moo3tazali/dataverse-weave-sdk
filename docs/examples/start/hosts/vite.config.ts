// #region vite-config-file
import { defineConfig, loadEnv } from 'vite';
import { createDataverseViteConfig } from './vite-dev-proxy.js';

export default defineConfig((environment) => createDataverseViteConfig(environment, loadEnv));
// #endregion vite-config-file
