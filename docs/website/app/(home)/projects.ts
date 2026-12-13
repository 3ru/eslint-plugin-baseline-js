type Project = {
  name: string;
  scope: string;
  config: `https://github.com/${string}`;
  logo: `/logos/ecosystem/${string}.svg`;
  wordmark?: { width: number; height: number };
  via?: typeof sharedBaselineConfig;
};

const sharedBaselineConfig = {
  name: "@sxzz/eslint-config",
  example:
    "https://github.com/sxzz/eslint-config/blob/529872177e8273e6b896bdb671f987078ea28fac/src/configs/baseline.ts#L10-L25",
} as const;

export const projects: readonly Project[] = [
  {
    name: "AWS",
    scope: "Graph Explorer",
    config:
      "https://github.com/aws/graph-explorer/blob/53dfba9152c2c9e543923994d4893ffab91ffe4b/vite.config.ts#L226-L245",
    logo: "/logos/ecosystem/aws.svg",
    wordmark: { width: 55, height: 34 },
  },
  {
    name: "OpenTelemetry",
    scope: "Browser SDK",
    config:
      "https://github.com/open-telemetry/opentelemetry-browser/blob/4ced91470ca2ca498c95549c180a89bf3df013f8/eslint.config.js#L32-L48",
    logo: "/logos/ecosystem/opentelemetry.svg",
  },
  {
    name: "ClickHouse",
    scope: "ClickStack Browser",
    config:
      "https://github.com/ClickHouse/clickstack-browser/blob/0dde71c8faa2388763154330c6af72a95a0ec447/eslint.config.js#L27-L42",
    logo: "/logos/ecosystem/clickstack.svg",
  },
  {
    name: "Leaflet",
    scope: "Mapping library",
    config:
      "https://github.com/Leaflet/Leaflet/blob/d912d524ff5d7d49a3f8ed25b555811393ca2415/eslint.config.js#L65-L74",
    logo: "/logos/ecosystem/leaflet.svg",
    wordmark: { width: 106, height: 28 },
  },
  {
    name: "Rolldown",
    via: sharedBaselineConfig,
    scope: "REPL",
    config:
      "https://github.com/rolldown/repl/blob/ffb958264e8abb0ce3ee42e3cdbe2245fa83e468/eslint.config.js#L1-L7",
    logo: "/logos/ecosystem/rolldown.svg",
  },
  {
    name: "Vue.js",
    via: sharedBaselineConfig,
    scope: "Babel JSX plugin",
    config:
      "https://github.com/vuejs/babel-plugin-jsx/blob/a8db828f01f68da38a67efcc50e3c743a69ee93f/eslint.config.js#L1-L12",
    logo: "/logos/ecosystem/vue.svg",
  },
  {
    name: "tsdown",
    via: sharedBaselineConfig,
    scope: "Library bundler",
    config:
      "https://github.com/rolldown/tsdown/blob/98211ef89db068a4e6384d9c85a3246836876aa0/eslint.config.js#L1-L16",
    logo: "/logos/ecosystem/tsdown.svg",
  },
  {
    name: "Element Plus",
    via: sharedBaselineConfig,
    scope: "Icons",
    config:
      "https://github.com/element-plus/element-plus-icons/blob/e9cb3c980a07eeb8c320bb39e9a2fe2217e0a258/eslint.config.js#L1-L3",
    logo: "/logos/ecosystem/element-plus.svg",
  },
];
