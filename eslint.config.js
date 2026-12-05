import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["node_modules/**", "gates/out/**", "gates/load/**", "test-results/**", "transcripts/**", "**/*.js"] },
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
  {
    files: ["src/**/*.ts"],
    ignores: ["src/modules/door/**", "src/modules/transfers/**", "src/shared/serialize.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: ["../../shared/serialize.ts", "../shared/serialize.ts", "./serialize.ts"].map((name) => ({
            name,
            importNames: ["serializeTicket"],
            message: "Only the door and transfers modules return a ticket with its code; use serializeTicketNoCode or the holder-aware order views.",
          })),
        },
      ],
    },
  },
);
