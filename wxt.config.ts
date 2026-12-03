import { defineConfig } from 'wxt';

// See https://wxt.dev/api/config.html
export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  manifest: ({ browser }) => ({
    name: 'Dev Mock & Chaos Testing Palette | APITrace',
    description: 'UI stress & chaos testing palette, empty-state simulator, route latency throttle, and frontend API debugging assistant.',
    version: '1.0.0',
    permissions: [
      'storage'
    ],
    host_permissions: ['<all_urls>'],
    icons: {
      16: 'icons/icon-16.png',
      32: 'icons/icon-32.png',
      48: 'icons/icon-48.png',
      128: 'icons/icon-128.png',
    },
    action: {
      default_title: 'Dev Mock & APITrace',
      default_icon: {
        16: 'icons/icon-16.png',
        32: 'icons/icon-32.png',
        48: 'icons/icon-48.png',
        128: 'icons/icon-128.png',
      },
    },
    commands: {
      'toggle-slideout': {
        suggested_key: {
          default: 'Alt+Shift+X',
          mac: 'Alt+Shift+X',
        },
        description: 'Toggle the Dev Mock & APITrace slide-out drawer on active tab',
      },
    },
    web_accessible_resources: [
      {
        resources: ['content-scripts/injected.js'],
        matches: ['<all_urls>']
      }
    ],
    ...(browser === 'firefox'
      ? {
          browser_specific_settings: {
            gecko: {
              id: 'dev-mock-apitrace@haseebahmedansarii.github.io',
              strict_min_version: '140.0',
              data_collection_permissions: {
                required: ['none'],
              },
            },
            gecko_android: {
              strict_min_version: '142.0',
            },
          },
        }
      : {}),
  })
});
