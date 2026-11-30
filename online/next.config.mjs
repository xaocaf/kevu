/** kevu is a static, client-only app: `next build` writes plain files to out/ and there is no server code. */
const config = {
  output: 'export',
  reactStrictMode: true,
  images: { unoptimized: true },
  eslint: { ignoreDuringBuilds: true },
};

export default config;
