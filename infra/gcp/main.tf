locals {
  name   = "wyklo"
  public = var.domain != null
  secrets = var.live_trading ? {
    for key, version in var.secret_versions : key => {
      id      = "${local.name}-${lower(replace(key, "_", "-"))}"
      version = tostring(version)
    }
  } : {}
}

resource "google_project_service" "api" {
  for_each = toset([
    "billingbudgets.googleapis.com", "compute.googleapis.com", "iam.googleapis.com",
    "monitoring.googleapis.com", "run.googleapis.com", "secretmanager.googleapis.com",
    "servicenetworking.googleapis.com", "sqladmin.googleapis.com"
  ])
  service            = each.key
  disable_on_destroy = false
}

resource "google_service_account" "runtime" {
  account_id = "${local.name}-run"
  depends_on = [google_project_service.api]
}

resource "google_secret_manager_secret_iam_member" "runtime" {
  for_each  = local.secrets
  secret_id = each.value.id
  role      = "roles/secretmanager.secretAccessor"
  member    = google_service_account.runtime.member
}

resource "google_cloud_run_v2_service" "app" {
  name                = local.name
  location            = var.region
  deletion_protection = true
  # Keep IAM authentication for private staging. Anonymous invocation is
  # permitted only behind the load balancer with the direct URL disabled.
  ingress              = local.public ? "INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER" : "INGRESS_TRAFFIC_ALL"
  invoker_iam_disabled = local.public
  default_uri_disabled = local.public

  scaling {
    min_instance_count = var.live_trading ? 1 : 0
    max_instance_count = var.max_instances
  }

  template {
    service_account                  = google_service_account.runtime.email
    max_instance_request_concurrency = 32
    timeout                          = "60s"

    vpc_access {
      egress = "PRIVATE_RANGES_ONLY"
      network_interfaces {
        network    = google_compute_network.app.name
        subnetwork = google_compute_subnetwork.run.name
      }
    }

    containers {
      image = var.image
      resources {
        limits   = { cpu = "1", memory = "512Mi" }
        cpu_idle = true
      }
      startup_probe {
        http_get {
          path = "/healthz"
        }
        period_seconds    = 5
        timeout_seconds   = 2
        failure_threshold = 24
      }

      dynamic "env" {
        for_each = {
          INSTANCE_CONNECTION_NAME = google_sql_database_instance.main.connection_name
          DB_USER                  = google_sql_user.runtime.name
          TRUST_EDGE               = tostring(local.public)
          LIVE_TRADING             = tostring(var.live_trading)
        }
        content {
          name  = env.key
          value = env.value
        }
      }

      dynamic "env" {
        for_each = local.secrets
        content {
          name = env.key
          value_source {
            secret_key_ref {
              secret  = env.value.id
              version = env.value.version
            }
          }
        }
      }
    }
  }

  lifecycle {
    precondition {
      condition = !var.live_trading || (
        local.public && var.high_availability && var.alert_email != null && length(local.secrets) == 2
      )
      error_message = "Live requires the HTTPS edge, regional HA, alert email and both pinned provider secret versions."
    }
  }
  depends_on = [google_project_iam_member.sql, google_secret_manager_secret_iam_member.runtime, google_sql_database.app]
}
