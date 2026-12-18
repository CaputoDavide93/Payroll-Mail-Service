# =============================================================================
# Payroll Mail Service — EC2 deployment (default region eu-west-1)
# =============================================================================
# Single t3.micro with Elastic IP at https://<domain_name> (allowed IPs
# only). nginx on the instance terminates TLS with a Let's Encrypt certificate.
# The instance pulls its image from ECR (scripts/deploy.sh builds and pushes it).
# Secrets stored in AWS Secrets Manager. Keep it stopped between pay runs.
#
# First-time setup:
#   1. cd terraform/bootstrap && terraform init && terraform apply && cd ..
#   2. cp backend.hcl.example backend.hcl, set the bucket it names, then: terraform init -backend-config=backend.hcl
#   3. cp terraform.tfvars.example terraform.tfvars  # fill in non-secret vars
#   4. Set secrets as env vars (never in files):
#        export TF_VAR_app_password="your-ui-password"  # gitleaks:allow (placeholder)
#        export TF_VAR_smtp_user="you@example.com"
#        export TF_VAR_smtp_pass="your-gmail-app-password"
#        export TF_VAR_from_email="you@example.com"
#        export TF_VAR_anthropic_api_key="sk-ant-..."   # optional
#   5. terraform plan
#   6. terraform apply
#   7. ../scripts/deploy.sh   # build + push the image to ECR and roll the instance
#
# After apply:
#   - Secrets are in AWS Secrets Manager (payroll-mail-service/<environment>/config)
#   - The EC2 instance fetches them at boot via its IAM role
#   - There is no SSH: open a shell with `aws ssm start-session --target <instance_id>`
# =============================================================================

terraform {
  required_version = ">= 1.5.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
  }

  backend "s3" {
    # Backends cannot use variables, so the account-specific values are passed at init:
    #   terraform init -backend-config=backend.hcl
    # Copy backend.hcl.example to backend.hcl (git-ignored) and fill it in.
    key     = "payroll-mail-service/terraform.tfstate"
    encrypt = true
  }
}

provider "aws" {
  region  = var.aws_region
  profile = var.aws_profile

  allowed_account_ids = length(var.allowed_account_ids) > 0 ? var.allowed_account_ids : null

  default_tags {
    tags = {
      Application = "PayrollMailService"
      Environment = var.environment
      ManagedBy   = "Terraform"
      Owner       = "YOUR_TEAM"
    }
  }
}
