import User from "../models/User.js";
import Business from "../models/Business.js";
import Customer from "../models/Customer.js";
import asyncHandler from "../middleware/asyncHandler.js";
import generateToken from "../utils/generateToken.js";
import {
  RESET_TTL_MS,
  createToken,
  hashToken,
  canExposeDevLink,
  sentRecently,
  sendPasswordResetEmail,
} from "../utils/authEmails.js";
import {
  availableOtpChannels,
  clearLoginOtp,
  clearOtp,
  issueLoginOtp,
  isValidOtpHash,
  issueOtp,
  loginOtpSelect,
  loginOtpTiming,
  maskPhone,
  OTP_MAX_ATTEMPTS,
  otpTiming,
  otpSelect,
} from "../utils/otp.js";
import logAudit from "../utils/audit.js";
import {
  validateBusinessSignup,
  validateCustomerSignup,
  validatePassword,
  validatePersonName,
  validatePhone,
} from "../utils/signupValidators.js";

const sanitize = (user) => ({
  _id: user._id,
  name: user.name,
  email: user.email,
  phone: user.phone,
  role: user.role,
  business: user.business,
  avatar: user.avatar,
  status: user.status,
  mustChangePassword: user.mustChangePassword,
  extraPermissions: user.extraPermissions || [],
});

const pendingVerificationResponse = (user, issued) => ({
  success: true,
  requiresVerification: true,
  email: user.email,
  phone: maskPhone(user.phone),
  channels: availableOtpChannels(user),
  ...issued,
  message: issued.delivery === "console"
    ? "Account created. The development OTP is in the backend console."
    : `Account created. We sent a verification code to ${issued.channel === "sms" ? maskPhone(user.phone) : user.email}.`,
});

// @desc    Register a new business owner (creates Business + User together)
// @route   POST /api/auth/register/business-owner
// @access  Public
// @body    { businessName, ownerName, email, phone, businessType, gstNumber, address, password }
export const registerBusinessOwner = asyncHandler(async (req, res) => {
  const {
    businessName,
    ownerName,
    email,
    phone,
    businessType,
    gstNumber,
    address,
    password,
  } = req.body;

  // Controlled onboarding: set ALLOW_PUBLIC_OWNER_REGISTRATION=false in .env
  // to require Super Admin to provision businesses (POST /api/business).
  // Defaults to allowed so existing behaviour is unchanged.
  if (process.env.ALLOW_PUBLIC_OWNER_REGISTRATION === "false") {
    res.status(403);
    throw new Error(
      "Business registration is by invitation only. Please contact the platform administrator."
    );
  }

  const errors = validateBusinessSignup(req.body);
  if (Object.keys(errors).length) {
    return res.status(400).json({ success: false, message: Object.values(errors)[0], errors });
  }

  const normalizedEmail = String(email).trim().toLowerCase();
  const existing = await User.findOne({ email: normalizedEmail }).select(otpSelect);
  if (existing) {
    if (existing.role !== "business_owner") {
      res.status(400);
      throw new Error("An account with this email already exists");
    }
    // Signed up earlier but never verified → send a fresh code (never
    // touch the stored password, so nobody can hijack a pending signup).
    if (existing.emailVerified === false) {
      const issued = await issueOtp(existing);
      return res.status(200).json(pendingVerificationResponse(existing, issued));
    }
    res.status(400);
    throw new Error("An account with this email already exists");
  }

  let business = await Business.findOne({ email: normalizedEmail });
  if (!business) {
    try {
      business = await Business.create({
        name: businessName,
        ownerName,
        email: normalizedEmail,
        phone,
        businessType,
        gstNumber,
        address,
      });
    } catch (error) {
      // Another signup may have created the uniquely-addressed business after
      // our initial lookup. Reuse it rather than creating duplicate records.
      if (error.code !== 11000) throw error;
      business = await Business.findOne({ email: normalizedEmail });
      if (!business) throw error;
    }
  }

  const user = await User.create({
    name: ownerName,
    email: normalizedEmail,
    phone,
    password,
    role: "business_owner",
    business: business._id,
    emailVerified: false,
  });

  const issued = await issueOtp(user);
  res.status(201).json(pendingVerificationResponse(user, issued));
});

// @desc    Register a new customer (self-signup, e.g. for Customer Portal)
// @route   POST /api/auth/register/customer
// @access  Public
export const registerCustomer = asyncHandler(async (req, res) => {
  const { name, email, phone, password } = req.body;

  const errors = validateCustomerSignup(req.body);
  if (Object.keys(errors).length) {
    return res.status(400).json({ success: false, message: Object.values(errors)[0], errors });
  }

  const normalizedEmail = String(email).trim().toLowerCase();
  const existing = await User.findOne({ email: normalizedEmail }).select(otpSelect);
  if (existing) {
    if (existing.role !== "customer") {
      res.status(400);
      throw new Error("An account with this email already exists");
    }
    if (existing.emailVerified === false) {
      const issued = await issueOtp(existing);
      return res.status(200).json(pendingVerificationResponse(existing, issued));
    }
    res.status(400);
    throw new Error("An account with this email already exists");
  }

  const user = await User.create({
    name,
    email: normalizedEmail,
    phone,
    password,
    role: "customer",
    emailVerified: false,
  });

  // NOTE: existing business Customer records with this email are linked only
  // AFTER the account is verified (see verifyOtp). Linking at signup let anyone
  // who typed a victim's email read that person's orders and invoices.
  const issued = await issueOtp(user);
  res.status(201).json(pendingVerificationResponse(user, issued));
});

// @desc    Verify a single-use six-digit email or SMS code.
// @route   POST /api/auth/verify-otp
// @access  Public
export const verifyOtp = asyncHandler(async (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  const { otp, channel } = req.body;
  if (!email || !/^\d{6}$/.test(String(otp || "")) || !["email", "sms"].includes(channel)) {
    return res.status(400).json({ success: false, code: "OTP_INVALID", message: "Enter the six-digit code sent to your selected channel." });
  }

  const user = await User.findOne({ email, emailVerified: false }).select(otpSelect);
  if (!user || !user.verificationOtpHash || user.verificationOtpChannel !== channel) {
    return res.status(400).json({ success: false, code: "OTP_INVALID", message: "The verification code is invalid. Request a new code and try again." });
  }

  if (!user.verificationOtpExpires || user.verificationOtpExpires <= new Date()) {
    await clearOtp(user._id, user.verificationOtpHash);
    return res.status(400).json({ success: false, code: "OTP_EXPIRED", message: "This verification code has expired. Request a new code." });
  }
  if ((user.verificationOtpAttempts || 0) >= OTP_MAX_ATTEMPTS) {
    return res.status(429).json({ success: false, code: "OTP_ATTEMPTS_EXCEEDED", message: "Too many incorrect codes. Request a new code after the resend cooldown." });
  }

  if (!isValidOtpHash(String(otp), user.verificationOtpSalt, user.verificationOtpHash)) {
    const attempts = user.verificationOtpAttempts || 0;
    const attempt = await User.updateOne(
      { _id: user._id, verificationOtpHash: user.verificationOtpHash, verificationOtpAttempts: attempts },
      { $inc: { verificationOtpAttempts: 1 } }
    );
    if (!attempt.modifiedCount) {
      return res.status(400).json({ success: false, code: "OTP_INVALID", message: "The verification code is invalid or has already been used." });
    }
    if (attempts + 1 >= OTP_MAX_ATTEMPTS) {
      await clearOtp(user._id, user.verificationOtpHash);
      return res.status(429).json({ success: false, code: "OTP_ATTEMPTS_EXCEEDED", message: "Too many incorrect codes. Request a new code after the resend cooldown." });
    }
    return res.status(400).json({ success: false, code: "OTP_INVALID", message: "The verification code is incorrect." });
  }

  const verified = await User.updateOne(
    {
      _id: user._id,
      emailVerified: false,
      verificationOtpHash: user.verificationOtpHash,
      verificationOtpExpires: { $gt: new Date() },
      verificationOtpAttempts: { $lt: OTP_MAX_ATTEMPTS },
    },
    {
      $set: { emailVerified: true },
      $unset: Object.fromEntries([
        "verificationOtpHash",
        "verificationOtpSalt",
        "verificationOtpExpires",
        "verificationOtpAttempts",
        "verificationOtpSentAt",
        "verificationOtpChannel",
      ].map((field) => [field, ""])),
    }
  );
  if (!verified.modifiedCount) {
    return res.status(400).json({ success: false, code: "OTP_INVALID", message: "The verification code is expired or has already been used." });
  }

  if (user.role === "customer") {
    await Customer.updateMany({ email: user.email.toLowerCase(), user: null }, { user: user._id });
  }
  await logAudit({
    business: user.business,
    user: user._id,
    action: "email_verified",
    targetType: "User",
    targetId: user._id,
    ip: req.ip,
  });

  res.status(200).json({ success: true, message: "Account verified successfully. You can now log in." });
});

// @desc    Send a new verification code. Same response whether or not the
//          email exists / is already verified (no account enumeration).
// @route   POST /api/auth/resend-otp
// @access  Public
// @body    { email, channel }
export const resendOtp = asyncHandler(async (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  const channel = req.body.channel || "email";
  if (!email) {
    res.status(400);
    throw new Error("Email is required");
  }

  const generic = {
    success: true,
    message: "If that account exists and is not yet verified, a new verification code has been sent.",
  };

  const user = await User.findOne({ email }).select(otpSelect);
  if (!user || user.emailVerified !== false) return res.status(200).json(generic);

  const issued = await issueOtp(user, channel);
  res.status(200).json({
    ...generic,
    ...issued,
    channels: availableOtpChannels(user),
    phone: maskPhone(user.phone),
  });
});

// @desc    Login any role
// @route   POST /api/auth/login
// @access  Public
export const login = asyncHandler(async (req, res) => {
  const { email, password } = req.body;

  if (!email || !password) {
    res.status(400);
    throw new Error("Email and password are required");
  }

  const normalizedEmail = String(email).trim().toLowerCase();
  const user = await User.findOne({ email: normalizedEmail })
    .select(`+password +verificationOtpExpires +verificationOtpSentAt ${loginOtpSelect}`);

  if (!user || !(await user.comparePassword(password))) {
    await logAudit({
      action: "login_failed",
      targetType: "User",
      ip: req.ip,
      meta: { email: normalizedEmail },
    });
    res.status(401);
    throw new Error("Invalid email or password");
  }

  if (user.status !== "active") {
    res.status(403);
    throw new Error("This account has been deactivated. Contact your administrator.");
  }

  // Checked only AFTER the password is correct, so this can't be used to probe
  // which emails exist.
  if (user.emailVerified === false) {
    return res.status(403).json({
      success: false,
      code: "EMAIL_NOT_VERIFIED",
      email: user.email,
      phone: maskPhone(user.phone),
      channels: availableOtpChannels(user),
      ...otpTiming(user),
      message: "Please verify your account before logging in. Enter the code sent to your registered email.",
    });
  }

  if (user.business) {
    const business = await Business.findById(user.business);
    if (business && business.status === "suspended") {
      res.status(403);
      throw new Error("This business account has been suspended. Contact support.");
    }
  }

  const loginOtpActive = user.loginOtpHash
    && user.loginOtpExpires
    && user.loginOtpExpires > new Date()
    && (user.loginOtpAttempts || 0) < OTP_MAX_ATTEMPTS;
  if (loginOtpActive) {
    return res.status(200).json({
      success: true,
      requiresLoginOtp: true,
      email: user.email,
      delivery: "existing",
      ...loginOtpTiming(user),
      message: `A login code was already sent to ${user.email}.`,
    });
  }

  const issued = await issueLoginOtp(user);
  res.status(200).json({
    success: true,
    requiresLoginOtp: true,
    email: user.email,
    ...issued,
    message: issued.delivery === "console"
      ? "The development login code is in the backend console."
      : `We sent a login code to ${user.email}.`,
  });
});

// @desc    Verify the email OTP required for every login
// @route   POST /api/auth/login/verify-otp
// @access  Public
export const verifyLoginOtp = asyncHandler(async (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  const { password, otp } = req.body;
  if (!email || !password || !/^\d{6}$/.test(String(otp || ""))) {
    return res.status(400).json({ success: false, code: "LOGIN_OTP_INVALID", message: "Enter your email, password and six-digit login code." });
  }

  const user = await User.findOne({ email })
    .select(`+password ${loginOtpSelect}`);
  if (!user || !(await user.comparePassword(password))) {
    return res.status(401).json({ success: false, message: "Invalid email or password." });
  }
  if (user.status !== "active") {
    return res.status(403).json({ success: false, message: "This account has been deactivated. Contact your administrator." });
  }
  if (user.emailVerified === false) {
    return res.status(403).json({ success: false, code: "EMAIL_NOT_VERIFIED", message: "Verify your account before logging in." });
  }
  if (user.business) {
    const business = await Business.findById(user.business);
    if (business && business.status === "suspended") {
      return res.status(403).json({ success: false, message: "This business account has been suspended. Contact support." });
    }
  }
  if (!user.loginOtpHash) {
    return res.status(400).json({ success: false, code: "LOGIN_OTP_INVALID", message: "No active login code. Submit your credentials to request a new code." });
  }
  if (!user.loginOtpExpires || user.loginOtpExpires <= new Date()) {
    await clearLoginOtp(user._id, user.loginOtpHash);
    return res.status(400).json({ success: false, code: "LOGIN_OTP_EXPIRED", message: "This login code has expired. Request a new one." });
  }
  if ((user.loginOtpAttempts || 0) >= OTP_MAX_ATTEMPTS) {
    return res.status(429).json({ success: false, code: "LOGIN_OTP_ATTEMPTS_EXCEEDED", message: "Too many incorrect codes. Request a new login code." });
  }

  if (!isValidOtpHash(String(otp), user.loginOtpSalt, user.loginOtpHash)) {
    const attempts = user.loginOtpAttempts || 0;
    const attempt = await User.updateOne(
      { _id: user._id, loginOtpHash: user.loginOtpHash, loginOtpAttempts: attempts },
      { $inc: { loginOtpAttempts: 1 } }
    );
    if (!attempt.modifiedCount) {
      return res.status(400).json({ success: false, code: "LOGIN_OTP_INVALID", message: "The login code is invalid or has already been used." });
    }
    if (attempts + 1 >= OTP_MAX_ATTEMPTS) {
      await clearLoginOtp(user._id, user.loginOtpHash);
      return res.status(429).json({ success: false, code: "LOGIN_OTP_ATTEMPTS_EXCEEDED", message: "Too many incorrect codes. Request a new login code." });
    }
    return res.status(400).json({ success: false, code: "LOGIN_OTP_INVALID", message: "The login code is incorrect." });
  }

  const now = new Date();
  const consumed = await User.updateOne(
    {
      _id: user._id,
      emailVerified: { $ne: false },
      loginOtpHash: user.loginOtpHash,
      loginOtpExpires: { $gt: now },
      loginOtpAttempts: { $lt: OTP_MAX_ATTEMPTS },
    },
    {
      $set: { lastLogin: now },
      $unset: Object.fromEntries([
        "loginOtpHash",
        "loginOtpSalt",
        "loginOtpExpires",
        "loginOtpAttempts",
      ].map((field) => [field, ""])),
    }
  );
  if (!consumed.modifiedCount) {
    return res.status(400).json({ success: false, code: "LOGIN_OTP_INVALID", message: "The login code is expired or has already been used." });
  }

  await logAudit({
    business: user.business,
    user: user._id,
    action: "login",
    targetType: "User",
    targetId: user._id,
    ip: req.ip,
  });
  const token = generateToken(user._id);
  return res.status(200).json({ success: true, token, data: sanitize(user) });
});

// @desc    Resend a login OTP after rechecking the password
// @route   POST /api/auth/login/resend-otp
// @access  Public
export const resendLoginOtp = asyncHandler(async (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  const { password } = req.body;
  if (!email || !password) {
    return res.status(400).json({ success: false, message: "Email and password are required." });
  }

  const user = await User.findOne({ email })
    .select(`+password +verificationOtpExpires +verificationOtpSentAt ${loginOtpSelect}`);
  if (!user || !(await user.comparePassword(password))) {
    return res.status(401).json({ success: false, message: "Invalid email or password." });
  }
  if (user.status !== "active") {
    return res.status(403).json({ success: false, message: "This account has been deactivated. Contact your administrator." });
  }
  if (user.emailVerified === false) {
    return res.status(403).json({
      success: false,
      code: "EMAIL_NOT_VERIFIED",
      email: user.email,
      channels: availableOtpChannels(user),
      ...otpTiming(user),
      message: "Verify your account before logging in.",
    });
  }
  if (user.business) {
    const business = await Business.findById(user.business);
    if (business && business.status === "suspended") {
      return res.status(403).json({ success: false, message: "This business account has been suspended. Contact support." });
    }
  }

  const issued = await issueLoginOtp(user);
  return res.status(200).json({
    success: true,
    requiresLoginOtp: true,
    email: user.email,
    ...issued,
    message: issued.delivery === "console"
      ? "The development login code is in the backend console."
      : `We sent a new login code to ${user.email}.`,
  });
});

// @desc    Get the currently logged-in user
// @route   GET /api/auth/me
// @access  Private
export const getMe = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: sanitize(req.user) });
});

// @desc    Update the current user's own profile (name, phone, avatar)
// @route   PUT /api/auth/me
// @access  Private
export const updateProfile = asyncHandler(async (req, res) => {
  const { name, phone, avatar } = req.body;

  const nameError = name !== undefined && name !== "" ? validatePersonName(name, "Full name") : "";
  const phoneError = phone ? validatePhone(phone, { required: false }) : "";
  if (nameError || phoneError) {
    res.status(400);
    throw new Error(nameError || phoneError);
  }

  const user = await User.findById(req.user._id);
  if (name) user.name = name;
  if (phone !== undefined) user.phone = phone;
  if (avatar !== undefined) user.avatar = avatar;

  await user.save();

  res.status(200).json({ success: true, data: sanitize(user) });
});

// @desc    Change the current user's password
// @route   PUT /api/auth/change-password
// @access  Private
// @body    { currentPassword, newPassword }
export const changePassword = asyncHandler(async (req, res) => {
  const { currentPassword, newPassword } = req.body;

  if (!currentPassword || !newPassword) {
    res.status(400);
    throw new Error("Current and new password are required");
  }
  const pwError = validatePassword(newPassword);
  if (pwError) {
    res.status(400);
    throw new Error(pwError);
  }
  if (newPassword === currentPassword) {
    res.status(400);
    throw new Error("New password must be different from the current password");
  }

  const user = await User.findById(req.user._id).select("+password");
  const matches = await user.comparePassword(currentPassword);
  if (!matches) {
    res.status(401);
    throw new Error("Current password is incorrect");
  }

  user.password = newPassword;
  user.mustChangePassword = false;
  await user.save();

  await logAudit({
    business: user.business,
    user: user._id,
    action: "password_changed",
    targetType: "User",
    targetId: user._id,
    ip: req.ip,
  });

  res.status(200).json({ success: true, message: "Password changed successfully" });
});

// @desc    Request a password reset — emails a time-limited reset link.
//          Always responds with the same success message whether or not
//          the email exists, so this endpoint can't be used to enumerate
//          registered accounts.
// @route   POST /api/auth/forgot-password
// @access  Public
// @body    { email }
export const forgotPassword = asyncHandler(async (req, res) => {
  const { email } = req.body;

  if (!email) {
    res.status(400);
    throw new Error("Email is required");
  }

  const genericResponse = {
    success: true,
    message: "If an account with that email exists, a password reset link has been sent.",
  };

  const user = await User.findOne({ email: String(email).trim().toLowerCase() }).select("+resetPasswordExpires");
  if (!user) {
    // Same response either way — don't leak whether the email is registered.
    return res.status(200).json(genericResponse);
  }
  if (user.emailVerified === false) return res.status(200).json(genericResponse);

  // Throttle: at most one reset email per minute per account.
  if (sentRecently(user.resetPasswordExpires, RESET_TTL_MS)) {
    return res.status(200).json(genericResponse);
  }

  // Store only the hash of the token, never the raw token.
  const { raw, hash } = createToken();
  user.resetPasswordToken = hash;
  user.resetPasswordExpires = new Date(Date.now() + RESET_TTL_MS);
  await user.save({ validateBeforeSave: false });

  let url;
  let result;
  try {
    ({ url, result } = await sendPasswordResetEmail(user, raw));
  } catch (error) {
    user.resetPasswordToken = undefined;
    user.resetPasswordExpires = undefined;
    await user.save({ validateBeforeSave: false });
    error.statusCode = error.statusCode || 503;
    throw error;
  }

  await logAudit({
    business: user.business,
    user: user._id,
    action: "password_reset_requested",
    targetType: "User",
    targetId: user._id,
    ip: req.ip,
  });

  // Only for local development with no SMTP configured: echo the link so the
  // flow can be tested without a mailbox. Never otherwise.
  if (canExposeDevLink(result)) {
    return res.status(200).json({ ...genericResponse, devResetUrl: url });
  }

  res.status(200).json(genericResponse);
});

// @desc    Complete a password reset using the token emailed by forgotPassword
// @route   POST /api/auth/reset-password/:token
// @access  Public
// @body    { newPassword }
export const resetPassword = asyncHandler(async (req, res) => {
  const { token } = req.params;
  const { newPassword } = req.body;

  const pwError = validatePassword(newPassword);
  if (pwError) {
    res.status(400);
    throw new Error(pwError);
  }

  const hashedToken = hashToken(token);

  const user = await User.findOne({
    resetPasswordToken: hashedToken,
    resetPasswordExpires: { $gt: new Date() },
  }).select("+resetPasswordToken +resetPasswordExpires");

  if (!user) {
    res.status(400);
    throw new Error("This reset link is invalid or has expired. Please request a new one.");
  }

  user.password = newPassword;
  user.mustChangePassword = false;
  user.resetPasswordToken = undefined;
  user.resetPasswordExpires = undefined;
  user.passwordChangedAt = new Date(); // invalidates every older login token
  await user.save();

  await logAudit({
    business: user.business,
    user: user._id,
    action: "password_reset_completed",
    targetType: "User",
    targetId: user._id,
    ip: req.ip,
  });

  res.status(200).json({ success: true, message: "Password reset successfully. You can now log in." });
});
