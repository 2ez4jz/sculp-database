import { makeHandler } from './handler.js';

Deno.serve(makeHandler((name:string)=>Deno.env.get(name)));
