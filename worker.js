import { CRICKETERS, esc, randId, norm, tg, addStats } from "./data.js";
import { startHC, endHC, handleHCCallback } from "./hc.js";

const CLUE_POINTS = [50, 40, 30, 20, 10];
const HINT_COOLDOWN_MS = 10000;

function guessCardText(player, level) {
  const pts = CLUE_POINTS[level - 1] || 10;
  const shown = player.clues.slice(0, level).map((c, i) => `<b>${i + 1}.</b> ${esc(c)}`).join("\n");
  return (
    `🕵️ <b>WHO AM I?</b>  •  <code>Clue ${level}/5</code>  •  <b>+${pts} pts</b>\n` +
    `<blockquote>${shown}</blockquote>\n` +
    `💬 <i>Type the cricketer's name in chat!</i>`
  );
}

function guessKeyboard(roundId, level) {
  if (level < 5) {
    return {
      inline_keyboard: [[
        { text: `💡 Next Clue (${CLUE_POINTS[level]} pts)`, callback_data: `guess_clue:${roundId}` }
      ]]
    };
  }
  return {
    inline_keyboard: [[
      { text: "🏳️ Reveal Answer", callback_data: `guess_reveal:${roundId}` }
    ]]
  };
}

async function isChatAdmin(env, chatId, userId) {
  const res = await tg(env, "getChatMember", { chat_id: chatId, user_id: userId });
  const status = res?.result?.status;
  return status === "administrator" || status === "creator";
}

async function pickNonRepeatingPlayer(env, chatId) {
  const hist = await env.DB.prepare("SELECT recent_json FROM guess_history WHERE chat_id = ?").bind(chatId).first();
  let recent = [];
  try { recent = hist ? JSON.parse(hist.recent_json) : []; } catch { recent = []; }

  const pool = [];
  for (let i = 0; i < CRICKETERS.length; i++) {
    if (!recent.includes(i)) pool.push(i);
  }
  const idx = pool.length
    ? pool[Math.floor(Math.random() * pool.length)]
    : Math.floor(Math.random() * CRICKETERS.length);

  recent.push(idx);
  const maxKeep = Math.max(1, CRICKETERS.length - 12);
  if (recent.length > maxKeep) recent = recent.slice(-maxKeep);

  await env.DB.prepare("INSERT OR REPLACE INTO guess_history (chat_id, recent_json) VALUES (?, ?)")
    .bind(chatId, JSON.stringify(recent)).run();
  return idx;
}

async function startGuessRound(env, chatId, replyToId = null) {
  const existing = await env.DB.prepare("SELECT * FROM guess_games WHERE chat_id = ?").bind(chatId).first();
  if (existing) {
    if (Date.now() - existing.updated_at > 5 * 60 * 1000) {
      await env.DB.prepare("DELETE FROM guess_games WHERE chat_id = ? AND round_id = ?")
        .bind(chatId, existing.round_id).run();
    } else {
      return existing;
    }
  }

  const idx = await pickNonRepeatingPlayer(env, chatId);
  const p = CRICKETERS[idx];
  const roundId = randId();

  const ins = await env.DB.prepare(
    "INSERT OR IGNORE INTO guess_games (chat_id, round_id, player_idx, clue_level, updated_at) VALUES (?, ?, ?, 1, ?)"
  ).bind(chatId, roundId, idx, Date.now()).run();
  if (!ins.meta || ins.meta.changes !== 1) {
    return await env.DB.prepare("SELECT * FROM guess_games WHERE chat_id = ?").bind(chatId).first();
  }

  const payload = {
    chat_id: chatId, parse_mode: "HTML",
    text: guessCardText(p, 1),
    reply_markup: guessKeyboard(roundId, 1)
  };
  if (replyToId) payload.reply_to_message_id = replyToId;
  await tg(env, "sendMessage", payload);
  return null;
}

async function handleSetup(env, origin) {
  if (!env.BOT_TOKEN) return new Response("❌ Missing BOT_TOKEN secret!", { status: 400 });
  if (!env.DB) return new Response("❌ Missing DB binding!", { status: 400 });

  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS players (
      chat_id TEXT, user_id TEXT, name TEXT, points INTEGER DEFAULT 0,
      wins INTEGER DEFAULT 0, runs INTEGER DEFAULT 0, guesses INTEGER DEFAULT 0,
      PRIMARY KEY (chat_id, user_id)
    )`),
    env.DB.prepare("DROP TABLE IF EXISTS hc_games"),
    env.DB.prepare(`CREATE TABLE hc_games (
      chat_id TEXT PRIMARY KEY, match_id TEXT, status TEXT, max_balls INTEGER DEFAULT 0,
      p1_id TEXT, p1_name TEXT, p2_id TEXT, p2_name TEXT, target_id TEXT, toss_winner TEXT,
      batter_id TEXT, batter_name TEXT, bowler_id TEXT, bowler_name TEXT,
      innings INTEGER DEFAULT 1, score1 INTEGER DEFAULT 0, score2 INTEGER DEFAULT 0,
      balls INTEGER DEFAULT 0, target INTEGER DEFAULT 0, bat_move INTEGER, bowl_move INTEGER,
      resolving INTEGER DEFAULT 0, ball_log TEXT DEFAULT '', last_event TEXT DEFAULT '', updated_at INTEGER
    )`),
    env.DB.prepare("DROP TABLE IF EXISTS guess_games"),
    env.DB.prepare(`CREATE TABLE guess_games (
      chat_id TEXT PRIMARY KEY, round_id TEXT, player_idx INTEGER,
      clue_level INTEGER DEFAULT 1, updated_at INTEGER
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS guess_history (
      chat_id TEXT PRIMARY KEY, recent_json TEXT DEFAULT '[]'
    )`)
  ]);

  const webhookRes = await tg(env, "setWebhook", {
    url: `${origin}/webhook`, allowed_updates: ["message", "callback_query"]
  });
  await tg(env, "setMyCommands", {
    commands: [
      { command: "hc", description: "Start 1v1 Hand Cricket" },
      { command: "superover", description: "Start 6-ball Super Over" },
      { command: "guess", description: "Play 5-Clue Guess the Cricketer" },
      { command: "endguess", description: "Admin: end current Guess round" },
      { command: "endhc", description: "End stuck Hand Cricket match" },
      { command: "top", description: "View GC Leaderboard" },
      { command: "me", description: "View your stats" },
      { command: "help", description: "How to play" }
    ]
  });
  return new Response(`✅ ICC Prime Arena V2 is LIVE!\n\nPlayers loaded: ${CRICKETERS.length}\nWebhook: ${JSON.stringify(webhookRes)}`, {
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
      text: `🏏 <b>ICC PRIME ARENA V2</b>\n━━━━━━━━━━━━━━━━\n• /hc — 1v1 Hand Cricket (Broadcast UI)\n• /superover — 6-Ball Super Over\n• /guess — 5-Clue Who Am I? (50→10 pts)\n• /endguess — Force-end active Guess (Admins)\n• /endhc — End stuck Hand Cricket match\n• /top — GC Leaderboard\n• /me — Your stats & rank`
    });
  }
  if (cmd === "/hc") return startHC(env, msg, 0);
  if (cmd === "/superover") return startHC(env, msg, 6);
  if (cmd === "/endhc") return endHC(env, msg);

  if (cmd === "/endguess") {
    const round = await env.DB.prepare("SELECT * FROM guess_games WHERE chat_id = ?").bind(chatId).first();
    if (!round) return tg(env, "sendMessage", { chat_id: chatId, text: "No active Guess round right now! Type /guess to start one." });

    const isPrivate = msg.chat.type === "private";
    const isStale = Date.now() - round.updated_at > 2 * 60 * 1000;
    const admin = isPrivate || isStale || await isChatAdmin(env, chatId, userId);

    if (!admin) {
      return tg(env, "sendMessage", {
        chat_id: chatId, reply_to_message_id: msg.message_id,
        text: "⏳ Only GC admins can force-end a fresh round (or wait 2 mins)."
      });
    }

    await env.DB.prepare("DELETE FROM guess_games WHERE chat_id = ? AND round_id = ?").bind(chatId, round.round_id).run();
    const p = CRICKETERS[round.player_idx];
    return tg(env, "sendMessage", {
      chat_id: chatId, parse_mode: "HTML",
      text: `🛑 <b>Round ended by ${esc(name)}!</b>\nThe cricketer was <b>${esc(p.name)}</b>.`,
      reply_markup: { inline_keyboard: [[{ text: "🔄 Next Cricketer", callback_data: "guess_next" }]] }
    });
  }

  if (cmd === "/guess") {
    const active = await startGuessRound(env, chatId, msg.message_id);
    if (active) {
      const p = CRICKETERS[active.player_idx];
      return tg(env, "sendMessage", {
        chat_id: chatId, reply_to_message_id: msg.message_id, parse_mode: "HTML",
        text: `📌 <i>Active round brought down:</i>\n\n${guessCardText(p, active.clue_level)}`,
        reply_markup: guessKeyboard(active.round_id, active.clue_level)
      });
    }
    return;
  }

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
      const pts = CLUE_POINTS[round.clue_level - 1] || 10;
      await addStats(env, chatId, userId, name, { points: pts, guesses: 1 });
      return tg(env, "sendMessage", {
        chat_id: chatId, reply_to_message_id: msg.message_id, parse_mode: "HTML",
        text: `🎉 <b>CRACKED ON CLUE ${round.clue_level}!</b>\nIt's <b>${esc(player.name)}</b>!\n<b>${esc(name)}</b> wins <b>+${pts} pts</b>! 🔥`,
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
    const active = await startGuessRound(env, chatId);
    if (active) {
      return toast("⚠️ A question is already active! Type /guess to bring it down or /endguess to skip it.", true);
    }
    return toast("Dropping next cricketer!");
  }

  if (data.startsWith("guess_clue:")) {
    const roundId = data.split(":")[1];
    const round = await env.DB.prepare("SELECT * FROM guess_games WHERE chat_id = ? AND round_id = ?").bind(chatId, roundId).first();
    if (!round) return toast("This round already ended!", true);
    if (round.clue_level >= 5) return toast("All 5 clues are already shown!", true);

    const elapsed = Date.now() - (round.updated_at || 0);
    if (elapsed < HINT_COOLDOWN_MS) {
      const wait = Math.ceil((HINT_COOLDOWN_MS - elapsed) / 1000);
      return toast(`⏳ Cooldown! Wait ${wait}s before unlocking the next clue.`, true);
    }

    const nextLevel = round.clue_level + 1;
    const upd = await env.DB.prepare(
      "UPDATE guess_games SET clue_level = ?, updated_at = ? WHERE chat_id = ? AND round_id = ? AND clue_level = ?"
    ).bind(nextLevel, Date.now(), chatId, roundId, round.clue_level).run();
    if (!upd.meta || upd.meta.changes !== 1) return toast("Clue already unlocked!");

    const p = CRICKETERS[round.player_idx];
    await toast(`Clue ${nextLevel} unlocked! (+${CLUE_POINTS[nextLevel - 1]} pts)`);
    return tg(env, "editMessageText", {
      chat_id: chatId, message_id: msgId, parse_mode: "HTML",
      text: guessCardText(p, nextLevel),
      reply_markup: guessKeyboard(roundId, nextLevel)
    });
  }

  if (data.startsWith("guess_reveal:")) {
    const roundId = data.split(":")[1];
    const round = await env.DB.prepare("SELECT * FROM guess_games WHERE chat_id = ? AND round_id = ?").bind(chatId, roundId).first();
    if (!round) return toast("This round already ended!", true);
    if (round.clue_level < 5) return toast("🔒 Unlock all 5 clues before revealing!", true);

    const del = await env.DB.prepare("DELETE FROM guess_games WHERE chat_id = ? AND round_id = ?").bind(chatId, roundId).run();
    if (!del.meta || del.meta.changes !== 1) return toast("Already revealed!");

    const p = CRICKETERS[round.player_idx];
    await toast("Answer revealed!");
    return tg(env, "editMessageText", {
      chat_id: chatId, message_id: msgId, parse_mode: "HTML",
      text: `🏳️ <b>REVEALED!</b> The cricketer was <b>${esc(p.name)}</b>.\n<blockquote>${esc(p.clues[4])}</blockquote>`,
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
      return new Response("🏏 ICC Prime Arena V2 is running!");
    } catch (err) {
      return new Response("OK");
    }
  }
};
