terraform {
  required_version = ">= 1.11, < 2"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 8.12.0"
    }
  }
  backend "gcs" {}
}

provider "google" {
  billing_project       = var.project_id
  user_project_override = true
  project               = var.project_id
  region                = var.region
}
