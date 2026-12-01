export interface LinkedInAccountRow {
  id: string;
  urn: string;
  display_name: string;
  account_type: "person" | "organization";
  client_id: string;
  client_secret: string;
  access_token: string;
  refresh_token: string;
  token_expires_at: string | null;
  /** When the refresh token dies (only apps LinkedIn grants refresh tokens to have one). */
  refresh_expires_at: string | null;
  /** The token_expires_at the operator was last warned about; '' = none. */
  warned_expiry: string;
  role: "brand" | "founder" | "community" | "other";
  status: "active" | "disabled" | "suspended";
  created_at: string;
  updated_at: string;
}

export interface LinkedInPostRow {
  id: string;
  account_id: string;
  text: string;
  kind: "text" | "article" | "image" | "video";
  article_url: string;
  article_title: string;
  article_desc: string;
  image_path: string;
  video_path: string;
  /** The social.publish.request id this post answers; '' = none. */
  source_request: string;
  visibility: "PUBLIC" | "CONNECTIONS" | "LOGGED_IN";
  status: "draft" | "scheduled" | "published" | "failed";
  scheduled_for: string | null;
  published_at: string | null;
  post_urn: string;
  impressions: number;
  likes: number;
  comments_count: number;
  shares: number;
  error: string;
  created_at: string;
  updated_at: string;
}

export interface LinkedInApp {
  client_id: string;
  client_secret: string;
  redirect_uri: string;
}
