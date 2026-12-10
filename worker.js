import { CRICKETERS, esc, randId, norm, tg, addStats } from "./data.js";
import { startHC, endHC, handleHCCallback } from "./hc.js";

async function startGuessRound(env, chatId, replyToId = null) {
  const idx = Math.floor(Math.random() * CRICKETERS.length);
  const p = CRICKETERS[idx];
  const roundId = randId();

  await env.DB.prepare(
    "INSERT OR REPLACE INTO guess_games (chat_id, round_id, player_idx, hint_used, updated_at) VALUES (?, ?, ?, 0, ?)"
  ).bind(chatId, roundId, idx, Date.now()).run();

  const payload = {
    chat_id: chatId, parse_mode: "HTML",
    text: `🕵️ <b>GUESS THE CRICKETER!</b>\n━━━━━━━━━━━━━━━━\n${p.clue}\n\n💬 Type the player's name in chat! (+25 pts)`,
    reply_markup: { inline_keyboard: [[
      { text: "💡 Hint", callback_data: `guess_hint:${roundId}` },
      { text: "⏭️ Skip", callback_data: `guess_skip:${roundId}` }
    ]] }
  };
  if (replyToId) payload.reply_to_message_id = replyToId;
  await tg(env, "sendMessage", payload);
}

async function handleSetup(env, origin) {
  if (!env.BOT_TOKEN) return new Response("❌ Missing BOT_TOKEN secret in Worker Settings!", { status: 400 });
  if (!env.DB) return new Response("❌ Missing DB binding in Worker Bindings!", { status: 400 });

  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS players (
      chat_id TEXT, user_id TEXT, name TEXT, points INTEGER DEFAULT 0,
      wins INTEGER DEFAULT 0, runs INTEGER DEFAULT 0, guesses INTEGER DEFAULT 0,
      PRIMARY KEY (chat_id, user_id)
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS hc_games (
      chat_id TEXT PRIMARY KEY, match_id TEXT, status TEXT, max_balls INTEGER DEFAULT 0,
      p1_id TEXT, p1_name TEXT, p2_id TEXT, p2_name TEXT, target_id TEXT, toss_winner TEXT,
      batter_id TEXT, batter_name TEXT, bowler_id TEXT, bowler_name TEXT,
      innings INTEGER DEFAULT 1, score1 INTEGER DEFAULT 0, score2 INTEGER DEFAULT 0,
      balls INTEGER DEFAULT 0, target INTEGER DEFAULT 0, bat_move INTEGER, bowl_move INTEGER,
      resolving INTEGER DEFAULT 0, last_event TEXT DEFAULT '', updated_at INTEGER
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS guess_games (
      chat_id TEXT PRIMARY KEY, round_id TEXT, player_idx INTEGER,
      hint_used INTEGER DEFAULT 0, updated_at INTEGER
    )`)
  ]);

  const webhookRes = await tg(env, "setWebhook", {
    url: `${origin}/webhook`, allowed_updates: ["message", "callback_query"]
  });
  await tg(env, "setMyCommands", {
    commands: [
      { command: "hc", description: "Start 1v1 Hand Cricket" },
      { command: "superover", description: "Start 6-ball Super Over" },
      { command: "guess", description: "Play Guess the Cricketer" },
      { command: "top", description: "View GC Leaderboard" },
      { command: "me", description: "View your stats" },
      { command: "endhc", description: "End stuck Hand Cricket match" },
      { command: "help", description: "How to play" }
    ]
  });

  return new Response(`✅ ICC Prime Arena Bot is LIVE!\n\nDatabase tables: READY\nWebhook: ${JSON.stringify(webhookRes)}`, {
    headers: { "Content-Type": "text/plain; charset=utf-8" }
  });
}

async function handleMessage(env, msg) {
  if (!msg.text || !msg.from || msg.from.is_bot) return;
  const chatId = String(msg.chat.id);
  const userId = String(msg.from.id);
  const name = msg.from.first_name || "Player";
  const text = msg.text.trim();
  const cmd = text.split(/\s+/)[0].toLowerCase().split("@")[0];

  if (cmd === "/start" || cmd === "/help") {
    return tg(env, "sendMessage", {
      chat_id: chatId, parse_mode: "HTML",
      text: `🏏 <b>ICC PRIME ARENA</b>\n━━━━━━━━━━━━━━━━\n• /hc — 1v1 Hand Cricket\n• /superover — 6-Ball Super Over\n• /guess — Guess the Cricketer (+25 pts)\n• /top — GC Leaderboard\n• /me — Your stats & rank\n• /endhc — Cancel stuck match`
    });
  }
  if (cmd === "/hc") return startHC(env, msg, 0);
  if (cmd === "/superover") return startHC(env, msg, 6);
  if (cmd === "/endhc") return endHC(env, msg);
  if (cmd === "/guess") return startGuessRound(env, chatId, msg.message_id);

  if (cmd === "/top") {
    const { results } = await env.DB.prepare(
      "SELECT name, points, wins, runs, guesses FROM players WHERE chat_id = ? ORDER BY points DESC, wins DESC, runs DESC LIMIT 10"
    ).bind(chatId).all();
    if (!results || !results.length) return tg(env, "sendMessage", { chat_id: chatId, text: "🏆 Leaderboard is empty! Play /hc or /guess." });
    const medals = ["🥇", "🥈", "🥉"];
    const lines = results.map((r, i) => `${medals[i] || `<b>${i + 1}.</b>`} <b>${esc(r.name)}</b> — <b>${r.points} pts</b> (🏆${r.wins} | 🏏${r.runs} | 🕵️${r.guesses})`);
    return tg(env, "sendMessage", { chat_id: chatId, parse_mode: "HTML", text: `🏆 <b>ICC PRIME GC LEADERBOARD</b>\n━━━━━━━━━━━━━━━━\n${lines.join("\n")}` });
  }

  if (cmd === "/me") {
    const row = await env.DB.prepare("SELECT * FROM players WHERE chat_id = ? AND user_id = ?").bind(chatId, userId).first();
    if (!row) return tg(env, "sendMessage", { chat_id: chatId, reply_to_message_id: msg.message_id, text: "No stats yet! Play /hc or /guess." });
    const rankRow = await env.DB.prepare("SELECT COUNT(*) + 1 AS rank FROM players WHERE chat_id = ? AND points > ?").bind(chatId, row.points).first();
    return tg(env, "sendMessage", {
      chat_id: chatId, reply_to_message_id: msg.message_id, parse_mode: "HTML",
      text: `📊 <b>${esc(row.name)}'s Arena Stats</b>\n━━━━━━━━━━━━━━━━\n🏅 GC Rank: <b>#${rankRow.rank}</b>\n⭐ Points: <b>${row.points}</b>\n🏆 Wins: <b>${row.wins}</b>\n🏏 Runs: <b>${row.runs}</b>\n🕵️ Guesses: <b>${row.guesses}</b>`
    });
  }

  if (!text.startsWith("/")) {
    const round = await env.DB.prepare("SELECT * FROM guess_games WHERE chat_id = ?").bind(chatId).first();
    if (!round) return;
    const player = CRICKETERS[round.player_idx];
    if (!player || !player.aliases.includes(norm(text))) return;

    const del = await env.DB.prepare("DELETE FROM guess_games WHERE chat_id = ? AND round_id = ?").bind(chatId, round.round_id).run();
    if (del.meta && del.meta.changes === 1) {
      const pts = round.hint_used ? 15 : 25;
      await addStats(env, chatId, userId, name, { points: pts, guesses: 1 });
      return tg(env, "sendMessage", {
        chat_id: chatId, reply_to_message_id: msg.message_id, parse_mode: "HTML",
        text: `🎉 <b>CORRECT!</b> It's <b>${esc(player.name)}</b>!\n<b>${esc(name)}</b> wins <b>+${pts} pts</b>! 🔥`,
        reply_markup: { inline_keyboard: [[{ text: "🔄 Next Cricketer", callback_data: "guess_next" }]] }
      });
    }
  }
}

async function handleCallback(env, cb) {
  const data = cb.data || "";
  const chatId = String(cb.message.chat.id);
  const msgId = cb.message.message_id;
  const toast = (text, alert = false) => tg(env, "answerCallbackQuery", { callback_query_id: cb.id, text, show_alert: alert });

  if (data.startsWith("hc_")) return handleHCCallback(env, cb, toast);

  if (data === "guess_next") {
    await toast("Dropping next cricketer!");
    return startGuessRound(env, chatId);
  }
  if (data.startsWith("guess_hint:")) {
    const roundId = data.split(":")[1];
    const round = await env.DB.prepare("SELECT * FROM guess_games WHERE chat_id = ? AND round_id = ?").bind(chatId, roundId).first();
    if (!round) return toast("This round already ended!");
    const p = CRICKETERS[round.player_idx];
    await env.DB.prepare("UPDATE guess_games SET hint_used = 1 WHERE chat_id = ? AND round_id = ?").bind(chatId, roundId).run();
    await toast("Hint unlocked! (+15 pts)");
    return tg(env, "editMessageText", {
      chat_id: chatId, message_id: msgId, parse_mode: "HTML",
      text: `🕵️ <b>GUESS THE CRICKETER!</b>\n━━━━━━━━━━━━━━━━\n${p.clue}\n💡 <b>Hint:</b> ${p.hint}\n\n💬 Type the player's name in chat! (+15 pts)`,
      reply_markup: { inline_keyboard: [[{ text: "⏭️ Skip", callback_data: `guess_skip:${roundId}` }]] }
    });
  }
  if (data.startsWith("guess_skip:")) {
    const roundId = data.split(":")[1];
    const round = await env.DB.prepare("SELECT * FROM guess_games WHERE chat_id = ? AND round_id = ?").bind(chatId, roundId).first();
    if (!round) return toast("This round already ended!");
    const del = await env.DB.prepare("DELETE FROM guess_games WHERE chat_id = ? AND round_id = ?").bind(chatId, roundId).run();
    if (!del.meta || del.meta.changes !== 1) return toast("Already skipped!");
    const p = CRICKETERS[round.player_idx];
    await toast("Skipped!");
    return tg(env, "editMessageText", {
      chat_id: chatId, message_id: msgId, parse_mode: "HTML",
      text: `⏭️ <b>Skipped!</b> The cricketer was <b>${esc(p.name)}</b>.\n${p.clue}`,
      reply_markup: { inline_keyboard: [[{ text: "🔄 Next Cricketer", callback_data: "guess_next" }]] }
    });
  }
}

export default {
  async fetch(request, env) {
    try {
      const url = new URL(request.url);
      if (url.pathname === "/setup") return await handleSetup(env, url.origin);
      if (url.pathname === "/webhook" && request.method === "POST") {
        const update = await request.json();
        if (update.message) await handleMessage(env, update.message);
        else if (update.callback_query) await handleCallback(env, update.callback_query);
        return new Response("OK");
      }
      return new Response("🏏 ICC Prime Arena Bot is running! Visit /setup once to connect.");
    } catch (err) {
      return new Response("OK");
    }
  }
};
  
