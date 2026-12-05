import js from "@eslint/js";
import tseslint from "typescript-eslint";

const SEAMS = ["seats/hold", "orders/inventory", "promos/redeem", "events/schemas", "identity/schemas", "teams/store"];
const MODULE_BOUNDARIES = [
  {
    regex: `^\\.\\./(?!\\.\\./)(?!(?:${SEAMS.join("|")})\\.ts$)`,
    message: `A module imports another module only through a documented seam (${SEAMS.map((x) => `${x}.ts`).join(", ")}); put shared code in src/shared.`,
  },
  { regex: "^\\.\\./\\.\\./(?!shared/)", message: "A module imports only src/shared and its own folder, never src/app.ts or src/server.ts." },
];
const SHARED_BOUNDARY = [{ regex: "^\\.\\./", message: "src/shared never imports a module or the app: modules depend on shared, not the reverse." }];
const noCodeTicket = (names) =>
  names.map((name) => ({
    name,
    importNames: ["serializeTicket"],
    message: "Only the door and transfers modules return a ticket with its code; use serializeTicketNoCode or the holder-aware order views.",
  }));
const restrict = (paths, patterns) => ({ "no-restricted-imports": ["error", { paths, patterns }] });
function boundaryBlocks() {
  return [
    {
      files: ["src/modules/**/*.ts"],
      ignores: ["src/modules/door/**", "src/modules/transfers/**"],
      rules: restrict(noCodeTicket(["../../shared/serialize.ts"]), MODULE_BOUNDARIES),
    },
    { files: ["src/modules/door/**/*.ts", "src/modules/transfers/**/*.ts"], rules: restrict([], MODULE_BOUNDARIES) },
    { files: ["src/shared/**/*.ts"], ignores: ["src/shared/serialize.ts"], rules: restrict(noCodeTicket(["./serialize.ts"]), SHARED_BOUNDARY) },
    { files: ["src/shared/serialize.ts"], rules: restrict([], SHARED_BOUNDARY) },
    { files: ["src/*.ts"], rules: restrict(noCodeTicket(["./shared/serialize.ts"]), []) },
  ];
}

export default tseslint.config(
  { ignores: ["node_modules/**", "gates/out/**", "gates/load/**", "test-results/**", "transcripts/**", "tests/holdout/**", "**/*.js"] },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: "error" },
    rules: {
      "@typescript-eslint/no-floating-promises": [
        "error",
        { allowForKnownSafeCalls: [{ from: "package", package: "node:test", name: ["test", "it", "describe", "suite"] }] },
      ],
      "@typescript-eslint/no-misused-promises": "error",
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
      "no-console": "error",
      eqeqeq: "error",
    },
  },
  ...boundaryBlocks(),
);
