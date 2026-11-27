/**
 * The cross-extension publishing contract. Another extension (e.g. Promo Studio) asks for a post with
 * `social.publish.request`; the extension that owns the network answers on `social.publish.result`:
 * `accepted` when it took the job, then `posted` (with the link) or `failed` (with why).
 * Requests for other platforms are ignored — each network's extension answers only for its own.
 */
export const SOCIAL_PUBLISH_REQUEST = "social.publish.request";
export const SOCIAL_PUBLISH_RESULT = "social.publish.result";

export interface PublishRequest {
  request_id: string;
  platform: string;
  video_path: string;
  caption: string;
  first_comment?: string;
  title?: string;
}
