/**
 * The catalog: MCP servers worth connecting, with what it takes to connect each.
 *
 * Curated by hand on purpose. An entry is here because its publisher maintains
 * it and its README states this exact URL or command — a registry scrape would
 * list hundreds of abandoned servers next to these. Picking one only fills the
 * add form: the operator still reads the command and confirms.
 *
 * Remote entries need nothing on the kernel host. Local ones run a command, so
 * the host needs that runner (`npx` comes with Node.js, `uvx` with uv).
 */

export type CatalogCategory = "code" | "browser" | "search" | "data" | "apps" | "cloud" | "ops";

export interface CatalogEntry {
  /** Suggested server name — becomes the mcp_<id>_* tool prefix. */
  id: string;
  name: string;
  by: string;
  category: CatalogCategory;
  about: string;
  /** Remote server: its endpoint. */
  url?: string;
  /** Local server: the command line, as its README gives it. */
  command?: string;
  /** Variables the command needs; the form asks for their values. */
  env?: string[];
  /** Something to know before connecting (acts on real data, needs a sandbox…). */
  caution?: string;
  repo: string;
}

export const CATEGORIES: Array<{ id: CatalogCategory; label: string; color: string }> = [
  { id: "code", label: "Código", color: "#22D3EE" },
  { id: "browser", label: "Navegador", color: "#A78BFA" },
  { id: "search", label: "Búsqueda", color: "#FBBF24" },
  { id: "data", label: "Datos", color: "#34D399" },
  { id: "apps", label: "Trabajo", color: "#F472B6" },
  { id: "cloud", label: "Nube", color: "#60A5FA" },
  { id: "ops", label: "Operación", color: "#FB923C" },
];

export const CATALOG: CatalogEntry[] = [
  // ── code ──
  {
    id: "context7", name: "Context7", by: "Upstash", category: "code",
    about: "Documentación actual de cualquier librería, para que el agente no programe contra una versión vieja.",
    url: "https://mcp.context7.com/mcp", repo: "https://github.com/upstash/context7",
  },
  {
    id: "github", name: "GitHub", by: "GitHub", category: "code",
    about: "Repositorios, issues, pull requests y Actions.",
    url: "https://api.githubcopilot.com/mcp/", repo: "https://github.com/github/github-mcp-server",
  },
  {
    id: "sentry", name: "Sentry", by: "Sentry", category: "code",
    about: "Errores y trazas de tus proyectos, con el contexto para corregirlos.",
    url: "https://mcp.sentry.dev/mcp", repo: "https://github.com/getsentry/toolkit",
  },

  // ── browser ──
  {
    id: "playwright", name: "Playwright", by: "Microsoft", category: "browser",
    about: "Abre un navegador y lo maneja: navega, hace clic, completa formularios y prueba sitios.",
    command: "npx @playwright/mcp@latest", repo: "https://github.com/microsoft/playwright-mcp",
  },
  {
    id: "chrome-devtools", name: "Chrome DevTools", by: "Google", category: "browser",
    about: "Depura un Chrome real: consola, red, rendimiento y capturas.",
    command: "npx -y chrome-devtools-mcp@latest", repo: "https://github.com/ChromeDevTools/chrome-devtools-mcp",
  },

  // ── search ──
  {
    id: "exa", name: "Exa", by: "Exa", category: "search",
    about: "Búsqueda web pensada para modelos, con el contenido de las páginas.",
    url: "https://mcp.exa.ai/mcp", repo: "https://github.com/exa-labs/exa-mcp-server",
  },
  {
    id: "firecrawl", name: "Firecrawl", by: "Firecrawl", category: "search",
    about: "Convierte cualquier sitio en markdown limpio: una página o el sitio entero.",
    command: "npx -y firecrawl-mcp@latest", env: ["FIRECRAWL_API_KEY"],
    repo: "https://github.com/firecrawl/firecrawl-mcp-server",
  },
  {
    id: "tavily", name: "Tavily", by: "Tavily", category: "search",
    about: "Búsqueda y extracción de contenido para modelos.",
    command: "npx -y tavily-mcp@latest", env: ["TAVILY_API_KEY"],
    repo: "https://github.com/tavily-ai/tavily-mcp",
  },
  {
    id: "brave-search", name: "Brave Search", by: "Brave", category: "search",
    about: "Búsqueda web, de noticias, imágenes y lugares con el índice de Brave.",
    command: "npx -y @brave/brave-search-mcp-server --transport stdio", env: ["BRAVE_API_KEY"],
    repo: "https://github.com/brave/brave-search-mcp-server",
  },
  {
    id: "apify", name: "Apify", by: "Apify", category: "search",
    about: "Miles de scrapers listos para usar: redes sociales, mapas, tiendas.",
    url: "https://mcp.apify.com", repo: "https://github.com/apify/apify-mcp-server",
  },

  // ── data ──
  {
    id: "supabase", name: "Supabase", by: "Supabase", category: "data",
    about: "Tablas, SQL, migraciones y logs de tus proyectos.",
    url: "https://mcp.supabase.com/mcp",
    caution: "Opera sobre datos reales: conectá un proyecto de desarrollo.",
    repo: "https://github.com/supabase/mcp",
  },
  {
    id: "neon", name: "Neon", by: "Neon", category: "data",
    about: "Postgres serverless: proyectos, ramas y consultas.",
    url: "https://mcp.neon.tech/mcp", repo: "https://github.com/neondatabase/mcp-server-neon",
  },
  {
    id: "mongodb", name: "MongoDB", by: "MongoDB", category: "data",
    about: "Consulta colecciones y esquemas. Arranca en solo lectura.",
    command: "npx -y mongodb-mcp-server@latest --readOnly", env: ["MDB_MCP_CONNECTION_STRING"],
    repo: "https://github.com/mongodb-js/mongodb-mcp-server",
  },
  {
    id: "redis", name: "Redis", by: "Redis", category: "data",
    about: "Lee, escribe y busca en una base Redis.",
    command: "uvx --from redis-mcp-server@latest redis-mcp-server --url redis://localhost:6379/0",
    repo: "https://github.com/redis/mcp-redis",
  },

  // ── apps ──
  {
    id: "notion", name: "Notion", by: "Notion", category: "apps",
    about: "Páginas y bases de datos de tu espacio de trabajo.",
    command: "npx -y @notionhq/notion-mcp-server", env: ["NOTION_TOKEN"],
    repo: "https://github.com/makenotion/notion-mcp-server",
  },
  {
    id: "atlassian", name: "Atlassian", by: "Atlassian", category: "apps",
    about: "Jira y Confluence: tickets, tableros y documentación.",
    url: "https://mcp.atlassian.com/v1/mcp", repo: "https://github.com/atlassian/atlassian-mcp-server",
  },
  {
    id: "elevenlabs", name: "ElevenLabs", by: "ElevenLabs", category: "apps",
    about: "Voces, narración y audio generado.",
    url: "https://api.elevenlabs.io/v1/mcp", repo: "https://github.com/elevenlabs/elevenlabs-mcp",
  },

  // ── cloud ──
  {
    id: "cloudflare", name: "Cloudflare", by: "Cloudflare", category: "cloud",
    about: "Workers, DNS, almacenamiento y logs de tu cuenta.",
    url: "https://mcp.cloudflare.com/mcp",
    caution: "Puede cambiar infraestructura real.",
    repo: "https://github.com/cloudflare/mcp-server-cloudflare",
  },
  {
    id: "terraform", name: "Terraform", by: "HashiCorp", category: "cloud",
    about: "Proveedores, módulos y políticas del registro de Terraform.",
    url: "https://mcp.terraform.io/mcp", repo: "https://github.com/hashicorp/terraform-mcp-server",
  },
  {
    id: "grafana", name: "Grafana", by: "Grafana Labs", category: "cloud",
    about: "Tableros, métricas, alertas e incidentes.",
    command: "uvx mcp-grafana", env: ["GRAFANA_URL", "GRAFANA_SERVICE_ACCOUNT_TOKEN"],
    repo: "https://github.com/grafana/mcp-grafana",
  },

  // ── ops ──
  {
    id: "stripe", name: "Stripe", by: "Stripe", category: "ops",
    about: "Clientes, pagos, facturas y suscripciones.",
    url: "https://mcp.stripe.com",
    caution: "Mueve dinero real: usá una cuenta o claves de prueba.",
    repo: "https://github.com/stripe/ai",
  },
  {
    id: "desktop-commander", name: "Desktop Commander", by: "Desktop Commander", category: "ops",
    about: "Terminal y archivos de la máquina donde corre el kernel.",
    command: "npx -y @wonderwhy-er/desktop-commander@latest",
    caution: "Actúa con los permisos del kernel sobre toda la máquina.",
    repo: "https://github.com/wonderwhy-er/DesktopCommanderMCP",
  },
];

/** The program a local entry needs on the kernel host: npx, uvx, docker… */
export function runnerOf(entry: CatalogEntry): string {
  return entry.command ? entry.command.trim().split(/\s+/)[0] : "";
}

/** Entries whose name, publisher or description contain every word of the query. */
export function searchCatalog(query: string, category: CatalogCategory | "all"): CatalogEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return CATALOG.filter((e) => {
    if (category !== "all" && e.category !== category) return false;
    const hay = `${e.id} ${e.name} ${e.by} ${e.about}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}
