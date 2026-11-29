const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const userSchema = new mongoose.Schema(
  {
    employee_id: { type: String, required: true, unique: true, trim: true, uppercase: true },
    name: { type: String, required: true, trim: true },
    mobile: { type: String, required: true, unique: true, trim: true },
    email: { type: String, required: true, unique: true, trim: true, lowercase: true },
    address: { type: String, trim: true, default: '' },
    password_hash: { type: String, required: true, select: false },
    role: { type: String, enum: ['developer', 'admin', 'acting_admin', 'picker', 'checker', 'stock_manager'], default: 'picker' },
    status: { type: String, enum: ['active', 'inactive'], default: 'active' },
    is_first_login: { type: Boolean, default: true },
    last_login_at: { type: Date, default: null },
    last_seen_at: { type: Date, default: null },
    last_device_platform: { type: String, trim: true, default: '' },
  },
  { timestamps: true }
);

userSchema.index({ last_seen_at: -1 });
userSchema.index({ status: 1, role: 1 });

// Hash password before saving
userSchema.pre('save', async function (next) {
  if (!this.isModified('password_hash')) return next();
  this.password_hash = await bcrypt.hash(this.password_hash, 12);
  next();
});

// Instance method: compare password
userSchema.methods.comparePassword = async function (candidatePassword) {
  return bcrypt.compare(candidatePassword, this.password_hash);
};

// Remove password_hash from JSON output
userSchema.methods.toJSON = function () {
  const obj = this.toObject();
  delete obj.password_hash;
  return obj;
};

module.exports = mongoose.model('User', userSchema);
