import tseslint from "typescript-eslint";

/**
 * Type-aware linting for every TypeScript file. typescript-eslint runs on its own
 * TypeScript 6 (see pnpm-workspace.yaml) because TypeScript 7 has no JS compiler API;
 * type checking proper (`pnpm typecheck`) still uses TypeScript 7.
 */
export default tseslint.config(
  { ignores: ["out/**", "dist/**", "node_modules/**", "build/**"] },
  {
    files: ["**/*.{ts,tsx}"],
    extends: [...tseslint.configs.strictTypeChecked],
    languageOptions: {
      parserOptions: {
        project: ["./tsconfig.node.json", "./tsconfig.web.json"],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/consistent-type-imports": ["error", { fixStyle: "inline-type-imports" }],
      "@typescript-eslint/restrict-template-expressions": ["error", { allowNumber: true }],
      "@typescript-eslint/no-confusing-void-expression": ["error", { ignoreArrowShorthand: true }],
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
    },
  },
  {
    files: ["tests/**/*.ts"],
    rules: {
      // Tests deliberately build edge-case values and use non-null shortcuts on fixtures.
      "@typescript-eslint/no-non-null-assertion": "off",
      "@typescript-eslint/no-unnecessary-condition": "off",
    },
  },
  {
    // Tooling configs that belong to no tsconfig project (e.g. src/renderer/*.config.ts) get syntax-level linting only.
    files: ["**/*.{js,mjs,cjs}", "src/renderer/*.config.ts"],
    extends: [tseslint.configs.disableTypeChecked],
  },
);
