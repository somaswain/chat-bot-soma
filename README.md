# Claude chatbot (Amazon Bedrock + GitHub Pages)

Static chat page in `site/` (GitHub Pages) calling an API Gateway HTTP API and a Lambda function (`backend/`) that invokes Claude on Amazon Bedrock. Supports up to 3 images per message. No AWS credentials are in the browser or the repo.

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

Copy the `ChatApiUrl` output into `site/config.js`, commit, and enable GitHub Pages for the `site/` folder (or publish it from your Pages branch).

## Limits

20 messages, 4,000 characters each, 3 images of at most 1 MB (resized in the browser), 5 MiB request body, 1,024 output tokens, 5 requests/second (burst 10), Lambda reserved concurrency 5.
