// modest-ui（npm: mdst-ui, MIT）を public/vendor に写す。サーバーは public/ だけを配るため
import { cpSync, mkdirSync } from "node:fs";
const out = new URL("../public/vendor/mdst-ui/", import.meta.url);
mkdirSync(out, { recursive: true });
const src = new URL("../node_modules/mdst-ui/", import.meta.url);
cpSync(new URL("dist/modest-ui.min.css", src), new URL("modest-ui.min.css", out));
cpSync(new URL("LICENSE", src), new URL("LICENSE.txt", out));
