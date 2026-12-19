import { connect } from "./cdp.mjs";
const k = await connect();
console.log(await k.evaluate(process.argv[2]));
k.close();
