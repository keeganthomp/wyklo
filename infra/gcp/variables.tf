variable "project_id" {
  description = "Dedicated GCP project with billing enabled."
  type        = string
  nullable    = false
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{4,28}[a-z0-9]$", var.project_id))
    error_message = "Use a project ID, not a project number."
  }
}

variable "region" {
  type     = string
  default  = "us-central1"
  nullable = false
}

variable "image" {
  description = "Artifact Registry digest, in this project and region."
  type        = string
  nullable    = false
  validation {
    condition     = startswith(var.image, "${var.region}-docker.pkg.dev/${var.project_id}/") && can(regex("/[a-z0-9_.-]+/[a-z0-9_./-]+@sha256:[0-9a-f]{64}$", var.image))
    error_message = "Pin the deployed image by SHA-256 in this project's regional Artifact Registry."
  }
}

variable "domain" {
  description = "A DNS hostname opts into public HTTPS via the load balancer and Cloud Armor."
  type        = string
  default     = null
  validation {
    condition     = var.domain == null ? true : length(var.domain) <= 253 && can(regex("^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?[.])+[a-z]{2,63}$", var.domain))
    error_message = "Use a lowercase DNS hostname without a scheme, port or path."
  }
}

variable "max_instances" {
  type     = number
  default  = 3
  nullable = false
  validation {
    condition     = var.max_instances >= 1 && var.max_instances <= 8 && floor(var.max_instances) == var.max_instances
    error_message = "Choose 1 to 8 instances. Review connection headroom before raising the limit."
  }
}

variable "high_availability" {
  type     = bool
  default  = false
  nullable = false
}

variable "live_trading" {
  type     = bool
  default  = false
  nullable = false
}

variable "secret_versions" {
  description = "Numeric Secret Manager versions only. Never pass secret values to Terraform."
  type        = map(number)
  default     = {}
  nullable    = false
  validation {
    condition = alltrue([for key, version in var.secret_versions :
      contains(["HELIUS_API_KEY", "BIRDEYE_API_KEY", "JUPITER_API_KEY", "SOLANA_RPC_URL"], key) && version >= 1 && floor(version) == version
    ])
    error_message = "Only positive integer versions of the Helius, Birdeye, Jupiter and Solana RPC secrets are supported."
  }
}
