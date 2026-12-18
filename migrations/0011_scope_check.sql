-- Whether the workspace was large enough to sync only the leads in play, the size it was measured against, and when:
-- JSON {"threshold": 5000, "large": true, "at": "<ISO time>"}. Every browser asks on every pull, so the answer is kept
-- here for an hour instead of counting up to 5,001 leads each time. NULL means not measured yet.
ALTER TABLE tenants ADD COLUMN scope_check TEXT;
