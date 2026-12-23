mock_provider "google" {
  mock_data "google_project" {
    defaults = { number = "123456789012" }
  }
}

variables {
  project_id      = "wyklo-test"
  billing_account = "000000-000000-000000"
  budget_usd      = 100
  secret_versions = { HELIUS_API_KEY = 1, BIRDEYE_API_KEY = 1 }
  image           = "us-central1-docker.pkg.dev/wyklo-test/images/wyklo@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
}

run "private_by_default" {
  command = plan
  assert {
    condition = (
      !google_cloud_run_v2_service.app.invoker_iam_disabled &&
      length(google_compute_global_forwarding_rule.edge) == 0 &&
      length(google_secret_manager_secret_iam_member.runtime) == 2 &&
      google_cloud_run_v2_service.app.scaling[0].min_instance_count == 0 &&
      google_cloud_run_v2_service.app.scaling[0].max_instance_count == 3 &&
      length(google_billing_budget.monthly.threshold_rules) == 4
    )
    error_message = "Private Paper should scale to zero without an edge or trading credentials."
  }
  assert {
    condition = (
      !google_sql_database_instance.main.settings[0].ip_configuration[0].ipv4_enabled &&
      google_sql_database_instance.main.settings[0].connector_enforcement == "REQUIRED" &&
      google_sql_database_instance.main.settings[0].backup_configuration[0].point_in_time_recovery_enabled &&
      google_sql_database_instance.main.settings[0].deletion_protection_enabled &&
      google_sql_database_instance.main.settings[0].disk_autoresize_limit == 50
    )
    error_message = "Keep SQL private, protected, recoverable and bounded."
  }
}

run "reject_missing_market_keys" {
  command = plan
  variables {
    secret_versions = { HELIUS_API_KEY = 1 }
  }
  expect_failures = [google_cloud_run_v2_service.app]
}

run "reject_unprotected_live" {
  command = plan
  variables {
    live_trading = true
  }
  expect_failures = [google_cloud_run_v2_service.app]
}

run "reject_unmonitored_live" {
  command = plan
  variables {
    domain            = "trade.example.com"
    high_availability = true
    live_trading      = true
    secret_versions = {
      HELIUS_API_KEY  = 1
      BIRDEYE_API_KEY = 1
      JUPITER_API_KEY = 1
      SOLANA_RPC_URL  = 2
    }
  }
  expect_failures = [google_cloud_run_v2_service.app]
}

run "reject_mutable_image" {
  command = plan
  variables {
    image = "us-central1-docker.pkg.dev/wyklo-test/images/wyklo:latest"
  }
  expect_failures = [var.image]
}

run "reject_unbounded_compute" {
  command = plan
  variables {
    max_instances = 0
  }
  expect_failures = [var.max_instances]
}

run "protected_live" {
  command = plan
  variables {
    domain            = "trade.example.com"
    live_trading      = true
    high_availability = true
    alert_email       = "ops@example.com"
    secret_versions = {
      HELIUS_API_KEY  = 1
      BIRDEYE_API_KEY = 1
      JUPITER_API_KEY = 1
      SOLANA_RPC_URL  = 2
    }
  }
  assert {
    condition = (
      google_cloud_run_v2_service.app.default_uri_disabled &&
      google_cloud_run_v2_service.app.scaling[0].min_instance_count == 1 &&
      google_cloud_run_v2_service.app.ingress == "INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER" &&
      google_sql_database_instance.main.settings[0].availability_type == "REGIONAL" &&
      length(google_secret_manager_secret_iam_member.runtime) == 4 &&
      length(google_compute_security_policy.edge) == 1 &&
      length(google_monitoring_alert_policy.operations) == 1
    )
    error_message = "Live requires protected ingress, regional SQL, versioned secrets and the requested monitoring."
  }
}
