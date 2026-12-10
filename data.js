import { PLAYERS_1 } from "./players1.js";
import { PLAYERS_2 } from "./players2.js";

export const CRICKETERS = [...PLAYERS_1, ...PLAYERS_2];

export const COMMENTARY = {
  1: ["Quick single! 🏃", "Nudged into the gap for 1.", "Smart strike rotation!"],
  2: ["Good hustle, 2 runs! 🏃‍♂️", "Placed neatly for a couple."],
  3: ["Three runs! Electric running! 💨", "Stopped at the ropes — 3 runs!"],
  4: ["CRACKING FOUR! 💥", "Classic cover drive — FOUR! 🔥", "Pierced the field for 4!"],
  5: ["5 RUNS! Overthrow chaos! 🤯", "Rare 5 added to the board!"],
  6: ["MASSIVE SIX! 🚀🔥", "OUT OF THE STADIUM — 6! 💣", "Into the second tier! SIX! 👑"]
};

export const esc = (s = "") =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export const randId = () => Math.random().toString(36).slice(2, 9);

export const norm = (s = "") =>
  s.toLowerCase().replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim();

export async function tg(env, method, body) {
  const res = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  return res.json().catch(() => ({}));
}

export async function addStats(env, chatId, userId, name, { points = 0, wins = 0, runs = 0, guesses = 0 }) {
  await env.DB.prepare(`
    INSERT INTO players (chat_id, user_id, name, points, wins, runs, guesses)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(chat_id, user_id) DO UPDATE SET
      name = excluded.name,
      points = points + excluded.points,
      wins = wins + excluded.wins,
      runs = runs + excluded.runs,
      guesses = guesses + excluded.guesses
  `).bind(chatId, userId, name, points, wins, runs, guesses).run();
}
  
