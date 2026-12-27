import { Bot, Context, InputFile, InlineKeyboard, type NextFunction } from "grammy";
import { log, chunkText, toSpeakable, type KernelConfig, type VoiceService, type InlineButton } from "@lifekernl/extension-sdk";

/** Telegram's hard limit on a message's text. */
const TELEGRAM_MAX_LENGTH = 4096;

/** An edit replaces one message and cannot be split: keep what fits and mark the cut. */
function fitOne(text: string): string {
  return text.length <= TELEGRAM_MAX_LENGTH ? text : `${text.slice(0, TELEGRAM_MAX_LENGTH - 1)}…`;
}

/** A reply's parse mode: null = plain text, unset = Markdown. */
function parseModeOf(mode: "Markdown" | "MarkdownV2" | "HTML" | null | undefined): "Markdown" | "MarkdownV2" | "HTML" | undefined {
  return mode === null ? undefined : (mode ?? "Markdown");
}

export type { InlineButton };

/** Context from an incoming Telegram message */
export interface TelegramMessageContext {
  userId: number;
  chatId: number;
  messageId: number;
  username?: string;
  firstName?: string;
  isReply: boolean;
  replyToMessageId?: number;
}

/** Response to send back to Telegram */
export interface TelegramResponse {
  text: string;
  /** For a voice note: what to say out loud. Set when `text` is empty
   *  because the answer was already streamed into the chat. */
  speak?: string;
  /** null = plain text (no parsing); unset = Markdown. */
  parseMode?: "Markdown" | "MarkdownV2" | "HTML" | null;
  replyToMessageId?: number;
  disableNotification?: boolean;
  inlineKeyboard?: InlineButton[][];  // Rows of buttons
}

/** Handler for incoming messages */
export type TelegramMessageHandler = (
  text: string,
  context: TelegramMessageContext,
) => Promise<TelegramResponse>;

/** Handler for callback queries (inline button presses) */
export type TelegramCallbackHandler = (
  data: string,
  context: TelegramMessageContext,
) => Promise<TelegramResponse>;

/** Longer answers go out as text only: a three-minute voice note is a podcast. */
const VOICE_REPLY_MAX_CHARS = 1500;

/** Handler for voice messages */
export type TelegramVoiceHandler = (
  transcription: string,
  context: TelegramMessageContext,
) => Promise<TelegramResponse>;

/**
 * Telegram transport layer using grammy.
 * Handles authentication, message routing, and sending.
 */
export class TelegramTransport {
  private bot: Bot;
  private allowedUsers: Set<number>;
  private defaultChatId: number | null;
  private messageHandler: TelegramMessageHandler | null = null;
  private callbackHandler: TelegramCallbackHandler | null = null;
  private voiceHandler: TelegramVoiceHandler | null = null;
  private voiceService: VoiceService | null = null;
  private respondWithVoice = false;
  private running = false;

  constructor(private config: KernelConfig["telegram"]) {
    if (!config.botToken) {
      throw new Error("TELEGRAM_BOT_TOKEN is required");
    }
    this.bot = new Bot(config.botToken);
    this.allowedUsers = new Set(config.allowedUserIds);
    this.defaultChatId = config.defaultChatId;

    this.setupMiddleware();
    this.setupHandlers();
  }

  /** Check if a user is authorized */
  private isAuthorized(userId: number): boolean {
    // If no whitelist configured, allow no one (secure by default)
    if (this.allowedUsers.size === 0) {
      return false;
    }
    return this.allowedUsers.has(userId);
  }

  /** Auth middleware - only allow whitelisted users */
  private authMiddleware = async (ctx: Context, next: NextFunction) => {
    const userId = ctx.from?.id;
    if (!userId) {
      log.warn("Telegram: message without user ID");
      return;
    }

    if (!this.isAuthorized(userId)) {
      log.warn(`Telegram: unauthorized access attempt from user ${userId}`);
      await ctx.reply("Unauthorized. Your user ID is: " + userId);
      return;
    }

    await next();
  };

  /** Extract message context from grammy context */
  private extractContext(ctx: Context): TelegramMessageContext {
    return {
      userId: ctx.from!.id,
      chatId: ctx.chat!.id,
      messageId: ctx.message?.message_id ?? ctx.callbackQuery?.message?.message_id ?? 0,
      username: ctx.from?.username,
      firstName: ctx.from?.first_name,
      isReply: !!ctx.message?.reply_to_message,
      replyToMessageId: ctx.message?.reply_to_message?.message_id,
    };
  }

  private setupMiddleware(): void {
    // Log all updates in debug mode
    this.bot.use(async (ctx, next) => {
      log.debug(`Telegram update: ${ctx.update.update_id}`);
      await next();
    });

    // Auth middleware
    this.bot.use(this.authMiddleware);
  }

  private setupHandlers(): void {
    // Text messages
    this.bot.on("message:text", async (ctx) => {
      if (!this.messageHandler) {
        await ctx.reply("Bot not ready yet.");
        return;
      }

      const text = ctx.message.text;
      const context = this.extractContext(ctx);

      log.info(`Telegram: received from ${context.username ?? context.userId}: "${text.slice(0, 50)}..."`);

      try {
        const response = await this.messageHandler(text, context);

        // Build inline keyboard if provided
        let keyboard: InlineKeyboard | undefined;
        if (response.inlineKeyboard && response.inlineKeyboard.length > 0) {
          keyboard = new InlineKeyboard();
          for (const row of response.inlineKeyboard) {
            for (const btn of row) {
              keyboard.text(btn.text, btn.callbackData);
            }
            keyboard.row();
          }
        }

        // An empty text is a sentinel: the handler already delivered the
        // reply out-of-band (e.g. the top-agent stream edits its own message),
        // so we must NOT post a duplicate.
        if (response.text) {
          await this.replyChunked(ctx, response.text, {
            parse_mode: parseModeOf(response.parseMode),
            reply_parameters: response.replyToMessageId
              ? { message_id: response.replyToMessageId }
              : undefined,
            disable_notification: response.disableNotification,
            reply_markup: keyboard,
          });
        }
      } catch (err) {
        log.error("Telegram: handler error", err);
        await ctx.reply("Error processing message. Check logs.");
      }
    });

    // Callback queries (inline buttons)
    this.bot.on("callback_query:data", async (ctx) => {
      if (!this.callbackHandler) {
        await ctx.answerCallbackQuery({ text: "Not configured" });
        return;
      }

      const data = ctx.callbackQuery.data;
      const context = this.extractContext(ctx);

      log.info(`Telegram: callback from ${context.username ?? context.userId}: "${data}"`);

      try {
        const response = await this.callbackHandler(data, context);
        await ctx.answerCallbackQuery();

        // Build inline keyboard if provided
        let keyboard: InlineKeyboard | undefined;
        if (response.inlineKeyboard && response.inlineKeyboard.length > 0) {
          keyboard = new InlineKeyboard();
          for (const row of response.inlineKeyboard) {
            for (const btn of row) {
              keyboard.text(btn.text, btn.callbackData);
            }
            keyboard.row();
          }
        }

        // Edit the original message if it exists, otherwise send new
        if (ctx.callbackQuery.message) {
          await ctx.editMessageText(fitOne(response.text), {
            parse_mode: parseModeOf(response.parseMode),
            reply_markup: keyboard,
          }).catch((err: unknown) => {
            // Someone else already wrote this same text (an operator question's
            // resolution edits its message too): nothing left to do.
            if (!/message is not modified/i.test(String(err))) throw err;
          });
        } else {
          await this.replyChunked(ctx, response.text, {
            parse_mode: parseModeOf(response.parseMode),
            reply_markup: keyboard,
          });
        }
      } catch (err) {
        log.error("Telegram: callback handler error", err);
        await ctx.answerCallbackQuery({ text: "Error" });
      }
    });

    // Photos (future: image analysis)
    this.bot.on("message:photo", async (ctx) => {
      const caption = ctx.message.caption ?? "";
      log.info(`Telegram: photo received with caption: "${caption}"`);
      await ctx.reply("Photo received. Image processing not yet implemented.");
    });

    // Voice notes: transcribe, answer, and answer out loud. Detached from the
    // update handler on purpose — the answer can be a minutes-long agent run,
    // and grammy handles updates one at a time, so awaiting it here would
    // freeze every other chat until the Chief finished.
    this.bot.on("message:voice", (ctx) => {
      void this.handleVoice(ctx).catch((err) => log.error("Telegram: voice handling crashed", err));
    });

    // Documents
    this.bot.on("message:document", async (ctx) => {
      const doc = ctx.message.document;
      log.info(`Telegram: document received: ${doc.file_name}`);
      await ctx.reply(`Document received: ${doc.file_name}. Document processing not yet implemented.`);
    });

    // Error handler
    this.bot.catch((err) => {
      log.error("Telegram bot error", err);
    });
  }

  /** Set the handler for incoming text messages */
  onMessage(handler: TelegramMessageHandler): void {
    this.messageHandler = handler;
  }

  /** Set the handler for callback queries */
  onCallback(handler: TelegramCallbackHandler): void {
    this.callbackHandler = handler;
  }

  /** Set the handler for voice messages (receives transcription) */
  onVoice(handler: TelegramVoiceHandler): void {
    this.voiceHandler = handler;
  }

  /** Set the voice service for transcription/synthesis */
  setVoiceService(service: VoiceService, respondWithVoice = false): void {
    this.voiceService = service;
    this.respondWithVoice = respondWithVoice;
    log.info(`Telegram: voice service enabled (respond with voice: ${respondWithVoice})`);
  }

  /** Start the bot (long polling) */
  async start(): Promise<void> {
    if (this.running) {
      log.warn("Telegram: already running");
      return;
    }

    log.info("Telegram: starting bot...");

    // Get bot info
    const me = await this.bot.api.getMe();
    log.info(`Telegram: bot started as @${me.username} (${me.id})`);

    this.running = true;

    // Start long polling (non-blocking)
    this.bot.start({
      onStart: () => {
        log.info("Telegram: long polling started");
      },
    });
  }

  /** Stop the bot */
  async stop(): Promise<void> {
    if (!this.running) return;

    log.info("Telegram: stopping bot...");
    await this.bot.stop();
    this.running = false;
    log.info("Telegram: bot stopped");
  }

  /** Check if bot is running */
  get isRunning(): boolean {
    return this.running;
  }

  /** Get the default chat ID for proactive messages */
  getDefaultChatId(): number | null {
    return this.defaultChatId;
  }

  // ── Outbound messaging ─────────────────────────────────

  /** Send a text message to a chat */
  async send(
    chatId: number,
    text: string,
    options?: {
      /** null = plain text (no parse_mode). Omitted = Markdown. */
      parseMode?: "Markdown" | "MarkdownV2" | "HTML" | null;
      disableNotification?: boolean;
      replyToMessageId?: number;
      /** Inline keyboard; only the last chunk carries it. */
      buttons?: InlineButton[][];
    },
  ): Promise<number> {
    // Over the limit it goes out as several messages; the first one carries
    // the reply reference, the last one the buttons and its id is returned.
    let lastId = 0;
    const pieces = chunkText(text, TELEGRAM_MAX_LENGTH);
    for (const [i, piece] of pieces.entries()) {
      const result = await this.bot.api.sendMessage(chatId, piece, {
        parse_mode: options?.parseMode === null ? undefined : (options?.parseMode ?? "Markdown"),
        disable_notification: options?.disableNotification,
        reply_parameters: i === 0 && options?.replyToMessageId
          ? { message_id: options.replyToMessageId }
          : undefined,
        reply_markup: i === pieces.length - 1 && options?.buttons
          ? { inline_keyboard: options.buttons.map((r) => r.map((b) => ({ text: b.text, callback_data: b.callbackData }))) }
          : undefined,
      });
      lastId = result.message_id;
    }
    return lastId;
  }

  /** Send to the default chat (for proactive notifications) */
  async sendToDefault(
    text: string,
    options?: {
      parseMode?: "Markdown" | "MarkdownV2" | "HTML";
      disableNotification?: boolean;
    },
  ): Promise<number | null> {
    if (!this.defaultChatId) {
      log.warn("Telegram: no default chat ID configured");
      return null;
    }
    return this.send(this.defaultChatId, text, options);
  }

  /** Send a photo */
  async sendPhoto(
    chatId: number,
    photo: Buffer | string,
    options?: {
      caption?: string;
      parseMode?: "Markdown" | "MarkdownV2" | "HTML";
    },
  ): Promise<number> {
    const input = typeof photo === "string" ? photo : new InputFile(photo);
    const result = await this.bot.api.sendPhoto(chatId, input, {
      caption: options?.caption,
      parse_mode: options?.parseMode,
    });
    return result.message_id;
  }

  /** Send a document/file */
  async sendDocument(
    chatId: number,
    document: Buffer | string,
    filename: string,
    options?: {
      caption?: string;
    },
  ): Promise<number> {
    const input = typeof document === "string"
      ? document
      : new InputFile(document, filename);
    const result = await this.bot.api.sendDocument(chatId, input, {
      caption: options?.caption,
    });
    return result.message_id;
  }

  /** Send a voice message */
  async sendVoice(
    chatId: number,
    audio: Buffer,
    options?: {
      caption?: string;
      duration?: number;
    },
  ): Promise<number> {
    const input = new InputFile(audio, "voice.ogg");
    const result = await this.bot.api.sendVoice(chatId, input, {
      caption: options?.caption,
      duration: options?.duration,
    });
    return result.message_id;
  }

  /** Send voice to default chat */
  async sendVoiceToDefault(
    audio: Buffer,
    options?: {
      caption?: string;
    },
  ): Promise<number | null> {
    if (!this.defaultChatId) {
      log.warn("Telegram: no default chat ID configured");
      return null;
    }
    return this.sendVoice(this.defaultChatId, audio, options);
  }

  /** Synthesize and send voice message */
  async sendTextAsVoice(
    chatId: number,
    text: string,
  ): Promise<number | null> {
    if (!this.voiceService) {
      log.warn("Telegram: voice service not configured");
      return null;
    }

    try {
      const synthesis = await this.voiceService.synthesize(text);
      return this.sendVoice(chatId, synthesis.audio);
    } catch (err) {
      log.error("Telegram: voice synthesis failed", err);
      return null;
    }
  }

  /**
   * ctx.reply for a text that may be over Telegram's 4096 limit: a long reply
   * goes out as several messages, the first carrying the reply reference and
   * the last the keyboard.
   */
  private async replyChunked(ctx: Context, text: string, options: NonNullable<Parameters<Context["reply"]>[1]> = {}): Promise<void> {
    const pieces = chunkText(text, TELEGRAM_MAX_LENGTH);
    for (const [i, piece] of pieces.entries()) {
      await ctx.reply(piece, {
        ...options,
        reply_parameters: i === 0 ? options.reply_parameters : undefined,
        reply_markup: i === pieces.length - 1 ? options.reply_markup : undefined,
      });
    }
  }

  /**
   * One voice note, end to end. The status line is edited in place: "🎧" while
   * whisper runs, then the transcript, so the operator sees what was heard
   * before the answer arrives (and can tell a mishearing from a bad answer).
   */
  private async handleVoice(ctx: Context): Promise<void> {
    const context = this.extractContext(ctx);
    log.info(`Telegram: voice note from ${context.username ?? context.userId}`);
    if (!this.voiceService?.enabled) {
      await ctx.reply("🎤 Voice is turned off in LifeKernl (Settings → AI → Voice).");
      return;
    }
    const chatId = ctx.chat?.id;
    const status = await ctx.reply("🎧 …").catch(() => null);
    const setStatus = async (text: string) => {
      if (status && chatId !== undefined) {
        await this.bot.api.editMessageText(chatId, status.message_id, fitOne(text)).catch(() => {});
      } else {
        await ctx.reply(text).catch(() => {});
      }
    };

    let heard: string;
    try {
      const file = await ctx.getFile();
      const response = await fetch(`https://api.telegram.org/file/bot${this.config.botToken}/${file.file_path}`);
      if (!response.ok) throw new Error(`download failed: ${response.status}`);
      const audio = Buffer.from(await response.arrayBuffer());
      heard = (await this.voiceService.transcribe(audio, { mimeType: "audio/ogg" })).text;
    } catch (err) {
      log.error("Telegram: voice transcription failed", err);
      await setStatus(`🎤 I couldn't transcribe that: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    if (!heard) {
      await setStatus("🎤 I couldn't hear anything in that note.");
      return;
    }
    await setStatus(`🎤 “${heard}”`);

    const handler = this.voiceHandler ?? this.messageHandler;
    if (!handler) {
      await ctx.reply("Bot not ready yet.");
      return;
    }
    let reply: TelegramResponse;
    try {
      reply = await handler(heard, context);
    } catch (err) {
      log.error("Telegram: voice handler failed", err);
      await ctx.reply("Error processing voice message. Check logs.");
      return;
    }
    if (reply.text) {
      await this.replyChunked(ctx, reply.text, { parse_mode: parseModeOf(reply.parseMode) })
        .catch(() => this.replyChunked(ctx, reply.text));
    }

    const speak = (reply.speak ?? reply.text ?? "").trim();
    if (!this.respondWithVoice || !speak) return;
    if (speak.length > VOICE_REPLY_MAX_CHARS) {
      await ctx.reply("🔇 Long answer — text only.").catch(() => {});
      return;
    }
    try {
      await ctx.replyWithChatAction("record_voice").catch(() => {});
      const synthesis = await this.voiceService.synthesize(toSpeakable(speak), { format: "ogg" });
      await ctx.replyWithVoice(new InputFile(synthesis.audio, "reply.ogg"));
    } catch (err) {
      log.warn("Telegram: voice reply failed, text only", err);
    }
  }

  /** Edit a previously sent message */
  async editMessage(
    chatId: number,
    messageId: number,
    text: string,
    parseMode?: "Markdown" | "MarkdownV2" | "HTML" | null,
  ): Promise<void> {
    await this.bot.api.editMessageText(chatId, messageId, fitOne(text), {
      parse_mode: parseMode === null ? undefined : (parseMode ?? "Markdown"),
    });
  }

  /** Delete a message */
  async deleteMessage(chatId: number, messageId: number): Promise<void> {
    await this.bot.api.deleteMessage(chatId, messageId);
  }
}
