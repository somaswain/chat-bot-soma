# Wigglebonk: Claude chatbot (Amazon Bedrock + GitHub Pages)

Crafted by Soma. A static chat page in `site/` (GitHub Pages) calling an API Gateway HTTP API and a Lambda function (`backend/`) that invokes Claude on Amazon Bedrock. No AWS credentials are in the browser or the repo.

## Features

- Chat with Markdown rendering (headings, bold, lists, tables, code blocks with a Copy button, links). Replies are built from DOM nodes only, never `innerHTML`.
- Up to 3 images per message, resized in the browser. Images are used for that message only and are never saved.
- Chat history: saved chats listed in the sidebar (open, delete, new chat). Stored in this browser's local storage only.
- Memory: up to 10 short notes (200 characters each) the visitor controls. They are sent with each message as background context and are never stored on the server.
- Responsive: sidebar always visible on laptops (900 px and wider), slide-in drawer on phones. Light and dark mode follow the device.
- Static assets carry a version query string (`?v=N` in `site/index.html`). Bump it when you change CSS or JS.

## Prerequisites

- The model must be a Claude model that supports image input, and the account must have Bedrock access to it in the target region. Confirm the exact model ID in the Bedrock console (`aws bedrock list-inference-profiles`). Opus 5.5 and 4.8 are available in ap-south-1 only through global inference profiles, for example `global.anthropic.claude-opus-5-5`.
- AWS CLI with credentials for the target account.

## Deploy

```bash
aws s3api create-bucket --bucket <artifact-bucket> --region <region> --create-bucket-configuration LocationConstraint=<region>
aws s3api put-public-access-block --bucket <artifact-bucket> --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
aws cloudformation package --template-file template.yaml --s3-bucket <artifact-bucket> --output-template-file packaged.yaml
aws cloudformation deploy --template-file packaged.yaml --stack-name chat-stack<suffix> \
  --capabilities CAPABILITY_NAMED_IAM CAPABILITY_AUTO_EXPAND \
  --parameter-overrides PagesOrigin=https://<user>.github.io ModelId=<model-or-profile-id> \
    FoundationModelId=<foundation-model-id> ResourceSuffix=<suffix>
aws cloudformation describe-stacks --stack-name chat-stack<suffix> --query "Stacks[0].Outputs"
```

Parameters:

| Parameter | Meaning |
|---|---|
| `PagesOrigin` | Exact https origin allowed by CORS (no path). |
| `ModelId` | Bedrock model or inference profile ID, for example `global.anthropic.claude-opus-5-5`. |
| `FoundationModelId` | Foundation model behind it, for example `anthropic.claude-opus-5-5`. Scopes IAM. |
| `ResourceSuffix` | Suffix on every resource name, for example `-kirochat`. |

Copy the `ChatApiUrl` output into `site/config.js` and commit. In the repository settings, set Pages > Source to "GitHub Actions". The workflow in `.github/workflows/pages.yml` publishes only the `site/` folder on each push to `main`.

## Limits

20 messages, 4,000 characters each, 10 memory notes of 200 characters, 3 images of at most 1 MB (resized in the browser), 5 MiB request body, 1,024 output tokens, 5 requests/second (burst 10), Lambda reserved concurrency 5.

## Security notes

- **No secrets in the repo or the page.** The browser only knows the public API URL (`site/config.js`). AWS credentials exist only as the Lambda execution role. `.gitignore` excludes `.env*`, `.aws-sam/`, `samconfig.toml` and `packaged.yaml`.
- **Least privilege.** The role can only call the one configured inference profile and its foundation model (restricted to calls through that profile) and write its own log group.
- **Anonymous endpoint.** Anyone on the internet can call the API directly; CORS only restricts browsers. Protection is throttling (5 rps, burst 10), reserved concurrency 5, input limits and a 1,024-token output cap. These limit cost, but they do not prevent it. Set an AWS Budget alarm on the account.
- **Content-Security-Policy.** `site/index.html` limits scripts, styles and network calls to this site and the API origin. If you change the API URL, update `connect-src` in that meta tag as well.
- **Pinned CI actions.** `.github/workflows/pages.yml` pins each action to a commit SHA. Update the SHAs deliberately when you upgrade.
- **GitHub account.** Turn on two-factor authentication, enable secret scanning and push protection, protect `main` (no force pushes), and use a fine-grained token limited to this repository.
