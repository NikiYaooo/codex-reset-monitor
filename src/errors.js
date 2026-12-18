export class AppError extends Error {
  constructor(message, options = {}) {
    super(message, options);
    this.name = this.constructor.name;
  }
}

export class ConfigError extends AppError {}

export class ValidationError extends AppError {}
