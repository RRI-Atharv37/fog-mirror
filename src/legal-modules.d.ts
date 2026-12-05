// vite.config.ts turns a Markdown file imported with ?legal into an HTML string at build time.
declare module "*.md?legal" {
  const html: string;
  export default html;
}
