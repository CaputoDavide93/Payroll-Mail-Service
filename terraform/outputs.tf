output "public_ip" {
  description = "Static public IP of the instance (Elastic IP)"
  value       = aws_eip.this.public_ip
}

output "app_url" {
  description = "URL to open in your browser (office IPs only)"
  value       = "https://${var.domain_name}"
}

output "ecr_repository_url" {
  value = aws_ecr_repository.this.repository_url
}

output "instance_id" {
  value = aws_instance.this.id
}
