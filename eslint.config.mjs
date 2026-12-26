import tseslint from "typescript-eslint";

// For packages/shared and apps/scraper. apps/web has its own, with the Next.js rules.
export default tseslint.config(tseslint.configs.recommended, {
  rules: {
    // `const { url: _url, ...rest } = item` is how a field is left out.
    "@typescript-eslint/no-unused-vars": ["error", { ignoreRestSiblings: true }],
  },
});
