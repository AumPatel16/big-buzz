"use strict";
/* Small helpers used by both the TV and the phones. All text goes through textContent, never HTML. */
const $ = (id) => document.getElementById(id);
function el(tag, props, ...kids) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "style") for (const [k, v] of Object.entries(value)) node.style.setProperty(k, v);
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  for (const kid of kids.flat(Infinity)) if (kid !== null && kid !== undefined && kid !== false) node.append(kid);
  return node;
}
const money = (n) => (n < 0 ? "\u2212$" : "$") + Math.abs(n).toLocaleString("en-US");
const signed = (n) => (n < 0 ? "\u2212$" : "+$") + Math.abs(n).toLocaleString("en-US");

const BUILD = document.querySelector("meta[name=build]").content;
const LETTERS = "BCDFGHJKLMNPQRSTVWXZ"; // no vowels, so a game code never spells anything
const tidyCode = (text) => { const c = String(text).toUpperCase().replace(/[^A-Z]/g, ""); return c.length === 8 && [...c].every((x) => LETTERS.includes(x)) ? c : ""; };
const spaced = (code) => code.slice(0, 4) + " " + code.slice(4);
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem("bigbuzz." + k)); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem("bigbuzz." + k, JSON.stringify(v)); return true; } catch (e) { return false; } },
};
sessionStorage.removeItem("bigbuzz.retry"); // everything loaded, see the script at the top of each page
