import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// Public-facing strings default to private-preview safe values. The public
// launch project overrides them with Vercel env vars at build time
// (VITE_SITE_TAG="PUBLIC BETA", VITE_ROBOTS="index,follow").
const HTML_DEFAULTS:Record<string,string>={
  VITE_SITE_TAG:'PRIVATE PREVIEW',
  VITE_ROBOTS:'noindex,nofollow,noarchive',
};
const htmlEnv=()=>({
  name:'pothatch-html-env',
  transformIndexHtml(html:string){
    return html.replace(/%([A-Z0-9_]+)%/g,(m,name)=>process.env[name]??HTML_DEFAULTS[name]??m);
  },
});

export default defineConfig({plugins:[react(),htmlEnv()],test:{environment:'jsdom',globals:true}});
