# No public forwarding rule, IP reservation, certificate or policy in private mode.
locals {
  edge_count = var.domain == null ? 0 : 1
}

resource "google_compute_global_address" "edge" {
  count      = local.edge_count
  name       = "${local.name}-edge"
  ip_version = "IPV4"

  depends_on = [google_project_service.api]
}

resource "google_compute_region_network_endpoint_group" "edge" {
  count                 = local.edge_count
  name                  = "${local.name}-run"
  region                = var.region
  network_endpoint_type = "SERVERLESS"

  cloud_run {
    service = google_cloud_run_v2_service.app.name
  }
}

resource "google_compute_security_policy" "edge" {
  count = local.edge_count
  name  = "${local.name}-edge"

  rule {
    priority = 100
    action   = "deny(403)"
    match {
      expr {
        expression = "!has(request.headers['host']) || (request.headers['host'].lower() != '${var.domain}' && request.headers['host'].lower() != '${var.domain}:443')"
      }
    }
  }

  # First match wins. Keep each endpoint's budget independent of chart traffic.
  dynamic "rule" {
    for_each = {
      trade = {
        priority   = 200
        expression = "request.method == 'POST' && request.path == '/api/trade'"
        requests   = 90
        seconds    = 60
      }
      room = {
        priority   = 300
        expression = "request.method == 'POST' && request.path == '/api/room'"
        requests   = 1350
        seconds    = 10
      }
      static = {
        priority   = 400
        expression = "(request.method == 'GET' || request.method == 'HEAD') && request.path.matches('^/(?:app|charts|paper-trading|chart-rooms|room/[A-Z0-9]+/[0-9]+[mhDW]|[a-zA-Z0-9_-]+[.](?:js|css|woff2|svg|txt|html|jpg|png|xml)|api/prices|api/candles/[A-Z]+/[0-9]+[mhDW])?$')"
        requests   = 600
        seconds    = 60
      }
    }
    content {
      priority    = rule.value.priority
      description = "Throttle ${rule.key} requests per source IP"
      action      = "throttle"
      match {
        expr {
          expression = rule.value.expression
        }
      }
      rate_limit_options {
        conform_action = "allow"
        exceed_action  = "deny(429)"
        enforce_on_key = "IP"
        rate_limit_threshold {
          count        = rule.value.requests
          interval_sec = rule.value.seconds
        }
      }
    }
  }

  rule {
    priority = 2147483647
    action   = "deny(403)"
    match {
      versioned_expr = "SRC_IPS_V1"
      config {
        src_ip_ranges = ["*"]
      }
    }
  }

  depends_on = [google_project_service.api]
}

resource "google_compute_backend_service" "edge" {
  count                  = local.edge_count
  name                   = "${local.name}-run"
  load_balancing_scheme  = "EXTERNAL_MANAGED"
  protocol               = "HTTP"
  security_policy        = google_compute_security_policy.edge[0].id
  custom_request_headers = ["X-Wyklo-Client-IP:{client_ip_address}"]

  backend {
    group = google_compute_region_network_endpoint_group.edge[0].id
  }
}

resource "google_compute_url_map" "edge" {
  count           = local.edge_count
  name            = "${local.name}-edge"
  default_service = google_compute_backend_service.edge[0].id
}

resource "google_compute_managed_ssl_certificate" "edge" {
  count = local.edge_count
  name  = "${local.name}-${substr(sha256(var.domain), 0, 12)}"

  managed {
    domains = [var.domain]
  }

  lifecycle {
    create_before_destroy = true
  }
  depends_on = [google_project_service.api]
}

resource "google_compute_ssl_policy" "edge" {
  count           = local.edge_count
  name            = "${local.name}-tls"
  profile         = "MODERN"
  min_tls_version = "TLS_1_2"

  depends_on = [google_project_service.api]
}

resource "google_compute_target_https_proxy" "edge" {
  count            = local.edge_count
  name             = "${local.name}-edge"
  url_map          = google_compute_url_map.edge[0].id
  ssl_policy       = google_compute_ssl_policy.edge[0].id
  ssl_certificates = [google_compute_managed_ssl_certificate.edge[0].id]
}

resource "google_compute_global_forwarding_rule" "edge" {
  count                 = local.edge_count
  name                  = "${local.name}-https"
  load_balancing_scheme = "EXTERNAL_MANAGED"
  ip_address            = google_compute_global_address.edge[0].address
  port_range            = "443"
  target                = google_compute_target_https_proxy.edge[0].id
}

output "edge_ipv4" {
  description = "Point the public hostname's DNS A record here for certificate issuance. Null in private mode."
  value       = one(google_compute_global_address.edge[*].address)
}
