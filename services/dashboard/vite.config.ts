import { sveltekit } from '@sveltejs/kit/vite';
import { defaultClientConditions, defaultServerConditions, defineConfig, type Plugin } from 'vite';

// Targets for the dev-server proxy. Defaults assume vite running on the host
// (developer laptop). When running inside Docker (the `dashboard-dev`
// compose service), set these to the docker network names — for example:
//   VITE_PROXY_API=http://kernel:3087
//   VITE_PROXY_MTW=ws://mtw-request:7741
const API_TARGET = process.env.VITE_PROXY_API ?? 'http://localhost:3086';
const KERNEL_TARGET = process.env.VITE_PROXY_MTW ?? 'ws://localhost:7741';

/**
 * The dev server asks for each component's styles with `?inline` to put them in
 * the first page. vite-plugin-svelte 3 drops that query when it resolves them,
 * and since Vite 6 the styles then come back empty and every page answers 500.
 * Goes away with Svelte 5 and its plugin.
 */
function keepInlineSvelteStyles(): Plugin {
	let root = '';
	return {
		name: 'kernl:keep-inline-svelte-styles',
		apply: 'serve',
		enforce: 'pre',
		configResolved(config) {
			root = config.root;
		},
		resolveId(id) {
			if (!/[?&]inline\b/.test(id) || !id.includes('svelte&type=style')) return;
			if (id.startsWith('/@fs/')) return id.slice('/@fs'.length);
			return id.startsWith(root) ? id : root + id;
		}
	};
}

export default defineConfig({
	plugins: [keepInlineSvelteStyles(), sveltekit()],
	server: {
		// Loopback, like the nginx dashboard the compose file publishes on
		// `127.0.0.1:3086` ("loopback only; the API behind it requires a token").
		// `host: true` used to be the default here, which quietly undid that: the
		// dev server answered on every interface and its `/api` proxy handed the
		// whole LAN a route to a kernel that was deliberately bound to loopback.
		//
		// The Docker case is unaffected — `dashboard-dev` in docker-compose.full.yml
		// passes `--host 0.0.0.0` on the command line, and publishes on 127.0.0.1
		// as well. Set VITE_DEV_HOST to override for anything else (a VM, a phone
		// on the same wifi), so opening it up is a decision someone makes on purpose.
		host: process.env.VITE_DEV_HOST ?? '127.0.0.1',
		// Let the dev server read $shared, which sits outside this package.
		fs: { allow: ['.', '../kernel/assets/extensions/_shared'] },
		proxy: {
			'/api': API_TARGET,
			'/ext-assets': API_TARGET,
			// The kernel's MCP endpoint only: a plain '/mcp' prefix also swallowed the
			// dashboard's own /mcp-bridge page, which then loaded as the API's answer.
			'^/mcp(/|\\?|$)': API_TARGET,
			// WebSocket via mtwRequest (Rust)
			'/mtw': { target: KERNEL_TARGET, ws: true, rewrite: (path) => path.replace(/^\/mtw/, '/ws') }
		}
	},
	resolve: {
		// vite-plugin-svelte 3 (Svelte 4) sets its own conditions, and since Vite 6
		// those replace the defaults instead of adding to them. Without 'browser',
		// Svelte resolves to its server build and the app dies on load.
		conditions: ['svelte', ...defaultClientConditions],
		// $shared lives outside this package (services/kernel/assets/extensions/_shared),
		// where there is no node_modules: its bare imports resolve from here.
		dedupe: ['svelte', 'dompurify']
	},
	ssr: {
		resolve: { conditions: ['svelte', ...defaultServerConditions] },
		noExternal: ['three']
	},
	optimizeDeps: {
		include: ['three']
	}
});
