import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

/**
 * Project connector contract v1 (docs/project-connector-v1.md) — commercial
 * data only. Every object strips unknown keys: if a project ever sends more
 * than the contract (patients, clinical data), it is dropped, never stored.
 */
const Usage = z.object({
  users: z.number().int().nonnegative(),
  practitioners: z.number().int().nonnegative(),
  encounters_30d: z.number().int().nonnegative(),
  appointments_30d: z.number().int().nonnegative(),
}).strip();

const Admin = z.object({
  name: z.string(),
  email: z.string(),
  phone: z.string().optional().default(""),
}).strip();

export const InstitutionV1 = z.object({
  id: z.string(),
  name: z.string(),
  country: z.string(),
  plan: z.string(),
  created_at: z.string(),
  last_active_at: z.string().nullable().optional().default(null),
  usage: Usage,
  admin: Admin,
}).strip();

export const WaitlistEntryV1 = z.object({
  name: z.string(),
  email: z.string(),
  institution: z.string().optional().default(""),
  created_at: z.string(),
}).strip();

export const SnapshotV1Schema = z.object({
  version: z.literal("v1"),
  generated_at: z.string().optional(),
  institutions: z.array(InstitutionV1).default([]),
  waitlist: z.array(WaitlistEntryV1).default([]),
}).strip();
export type SnapshotV1 = z.infer<typeof SnapshotV1Schema>;

/**
 * Funnel events (contract v2, additive). Only an opaque user_ref and growth
 * attributes: unknown keys (email, name, clinical data) are stripped, never stored.
 */
const FunnelBase = z.object({ user_ref: z.string().min(1).max(200), at: z.string() });
const UTM_ALIASES: Record<string, string> = { utm_source: "source", utm_medium: "medium", utm_campaign: "campaign", utm_content: "content" };
/** `utm_source` & co. are what a signup form has at hand: read as `source` & co. when those are absent. */
const utmAliases = (v: unknown) => {
  if (!v || typeof v !== "object" || Array.isArray(v)) return v;
  const o = { ...(v as Record<string, unknown>) };
  for (const [from, to] of Object.entries(UTM_ALIASES)) if (o[to] === undefined && typeof o[from] === "string") o[to] = o[from];
  return o;
};
export const FunnelSignupV2 = z.preprocess(utmAliases, FunnelBase.extend({
  source: z.string().max(100).optional(), medium: z.string().max(100).optional(),
  campaign: z.string().max(200).optional(), content: z.string().max(200).optional(),
  specialty: z.string().max(100).optional(), province: z.string().max(100).optional(),
  /** The kind of account (e.g. a professional or a patient), as the project names it. */
  role: z.string().max(50).optional(),
  /** The referral code the signup arrived with: ties the signup to the one who invited. */
  ref_code: z.string().max(100).optional(),
}).strip());
export const FunnelProfileV2 = FunnelBase.extend({
  specialty: z.string().max(100).optional(), province: z.string().max(100).optional(),
}).strip();
export const FunnelActivatedV2 = FunnelBase.extend({ rule: z.string().max(100) }).strip();
export const FunnelChurnedV2 = FunnelBase.extend({ reason: z.string().max(200).optional() }).strip();
/** Referrals: who invited whom, both as opaque refs. */
export const ReferralInvitedV2 = FunnelBase.extend({ invitee_ref: z.string().min(1).max(200), channel: z.string().max(50).optional() }).strip();
export const ReferralAcceptedV2 = FunnelBase.extend({ inviter_ref: z.string().min(1).max(200) }).strip();
/** The invitee met the project's bar (for example: activated and served its first patients): the inviter earns the reward. */
export const ReferralQualifiedV2 = FunnelBase.extend({ inviter_ref: z.string().min(1).max(200), invitee_ref: z.string().min(1).max(200) }).strip();
export const FUNNEL_TYPES = ["user.signed_up", "user.email_verified", "user.profile_completed",
  "professional.verified", "user.activated", "user.churned", "referral.invited", "referral.accepted", "referral.qualified"] as const;
export type FunnelType = typeof FUNNEL_TYPES[number];
const funnel = <T extends string, S extends z.ZodTypeAny>(type: T, data: S) =>
  z.object({ event_id: z.string(), type: z.literal(type), occurred_at: z.string(), data }).strip();

export const WebhookEventSchema = z.discriminatedUnion("type", [
  z.object({ event_id: z.string(), type: z.literal("institution.created"), occurred_at: z.string(), data: InstitutionV1 }).strip(),
  z.object({ event_id: z.string(), type: z.literal("waitlist.joined"), occurred_at: z.string(), data: WaitlistEntryV1 }).strip(),
  z.object({
    event_id: z.string(), type: z.literal("usage.threshold"), occurred_at: z.string(),
    data: z.object({ institution_id: z.string(), metric: z.string(), value: z.number() }).strip(),
  }).strip(),
  z.object({
    event_id: z.string(), type: z.literal("plan.changed"), occurred_at: z.string(),
    data: z.object({ institution_id: z.string(), from: z.string(), to: z.string() }).strip(),
  }).strip(),
  funnel("user.signed_up", FunnelSignupV2),
  funnel("user.email_verified", FunnelBase.strip()),
  funnel("user.profile_completed", FunnelProfileV2),
  funnel("professional.verified", FunnelBase.strip()),
  funnel("user.activated", FunnelActivatedV2),
  funnel("user.churned", FunnelChurnedV2),
  funnel("referral.invited", ReferralInvitedV2),
  funnel("referral.accepted", ReferralAcceptedV2),
  funnel("referral.qualified", ReferralQualifiedV2),
]);
export type WebhookEvent = z.infer<typeof WebhookEventSchema>;

/** `sha256=<hex>` HMAC of the raw request body. */
export function sign(rawBody: string, secret: string): string {
  return `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;
}

/** Constant-time check of the X-Kernl-Signature header against the raw body. */
/**
 * `GET {url}/events?since=<iso8601>`: the same events a project would push by webhook, pulled by LifeKernl with the
 * snapshot's bearer token. For a LifeKernl with no public address (no tunnel): nothing has to reach it.
 * `next_since` is the cursor for the next call; without it LifeKernl keeps the newest `occurred_at` it saw.
 */
export const EventsPageSchema = z.object({
  events: z.array(z.unknown()),
  next_since: z.string().optional(),
}).strip();

export function verifySignature(rawBody: string, header: string, secret: string): boolean {
  if (!secret || !header) return false;
  const a = Buffer.from(sign(rawBody, secret));
  const b = Buffer.from(header);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function describeZodError(err: z.ZodError): string {
  return err.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
}
