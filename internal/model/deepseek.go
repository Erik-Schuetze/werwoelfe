package model

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
)

// DefaultBaseURL is the only model endpoint the engine talks to by default. The
// API key is sent as a Bearer token to base_url + "/chat/completions", so
// allowing an arbitrary base_url lets a caller exfiltrate DEEPSEEK_API_KEY (and
// turns the game pod into an SSRF primitive). Production configuration is
// therefore pinned to this origin.
const DefaultBaseURL = "https://api.deepseek.com"

// DefaultTrustedBaseURLs returns the production model.base_url allowlist.
func DefaultTrustedBaseURLs() []string {
	return []string{DefaultBaseURL}
}

type baseURLOrigin struct {
	scheme   string
	hostname string
	port     string
}

func defaultPort(scheme string) string {
	if scheme == "https" {
		return "443"
	}
	return "80"
}

// parseBaseURLOrigin parses an origin-only http(s) URL, rejecting userinfo,
// paths, queries, fragments and non-http(s) schemes. Keeping the model endpoint
// an origin (not a URL that merely shares a host) is what makes an exact
// allowlist meaningful.
func parseBaseURLOrigin(raw string) (baseURLOrigin, error) {
	if raw == "" || strings.TrimSpace(raw) != raw {
		return baseURLOrigin{}, fmt.Errorf("must be a non-empty absolute URL without surrounding whitespace")
	}
	if strings.ContainsAny(raw, "\\\r\n\t") {
		return baseURLOrigin{}, fmt.Errorf("contains unsupported characters")
	}
	parsed, err := url.Parse(raw)
	if err != nil {
		return baseURLOrigin{}, fmt.Errorf("is not a valid URL")
	}
	if parsed.User != nil {
		return baseURLOrigin{}, fmt.Errorf("must not contain userinfo")
	}
	scheme := strings.ToLower(parsed.Scheme)
	if scheme != "https" && scheme != "http" {
		return baseURLOrigin{}, fmt.Errorf("must use the https scheme")
	}
	if parsed.Host == "" || parsed.Opaque != "" {
		return baseURLOrigin{}, fmt.Errorf("must name a host")
	}
	if parsed.Path != "" && parsed.Path != "/" {
		return baseURLOrigin{}, fmt.Errorf("must not include a path")
	}
	if parsed.RawQuery != "" || parsed.ForceQuery || parsed.Fragment != "" {
		return baseURLOrigin{}, fmt.Errorf("must not include a query or fragment")
	}
	hostname := strings.ToLower(parsed.Hostname())
	if hostname == "" {
		return baseURLOrigin{}, fmt.Errorf("must name a host")
	}
	port := parsed.Port()
	if port == "" {
		port = defaultPort(scheme)
	}
	// url.Parse validates the port syntax only loosely; require digits so an
	// odd host like "api.deepseek.com:abc" can never be treated as a match.
	for _, r := range port {
		if r < '0' || r > '9' {
			return baseURLOrigin{}, fmt.Errorf("has an invalid port")
		}
	}
	return baseURLOrigin{scheme: scheme, hostname: hostname, port: port}, nil
}

func (o baseURLOrigin) String() string {
	host := o.hostname
	if strings.Contains(host, ":") {
		host = "[" + host + "]"
	}
	if o.port != defaultPort(o.scheme) {
		host += ":" + o.port
	}
	return o.scheme + "://" + host
}

// normalizeTrustedBaseURL checks rawBaseURL against allowedOrigins and returns
// the canonical origin (without a trailing slash).
func normalizeTrustedBaseURL(rawBaseURL string, allowedOrigins []string) (string, error) {
	origin, err := parseBaseURLOrigin(rawBaseURL)
	if err != nil {
		return "", fmt.Errorf("model.base_url %v", err)
	}
	if len(allowedOrigins) == 0 {
		return "", fmt.Errorf("model.base_url allowlist is empty")
	}
	for _, allowed := range allowedOrigins {
		trusted, err := parseBaseURLOrigin(allowed)
		if err != nil {
			continue
		}
		if origin == trusted {
			return origin.String(), nil
		}
	}
	return "", fmt.Errorf(
		"model.base_url %q is not allowed; permitted origins: %s",
		rawBaseURL, strings.Join(allowedOrigins, ", "),
	)
}

// ValidateBaseURL checks that baseURL is one of the production trusted model
// origins. It is called by config.Load and by NewDeepSeek so a configuration
// error is reported before any request can send the API key.
func ValidateBaseURL(baseURL string) error {
	_, err := normalizeTrustedBaseURL(baseURL, DefaultTrustedBaseURLs())
	return err
}

type Client struct {
	baseURL     string
	apiKey      string
	model       string
	temperature float64
	http        *http.Client
}

type Message struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

type chatRequest struct {
	Model    string    `json:"model"`
	Messages []Message `json:"messages"`
	Thinking struct {
		Type string `json:"type"`
	} `json:"thinking"`
	Temperature    float64 `json:"temperature"`
	ResponseFormat struct {
		Type string `json:"type"`
	} `json:"response_format"`
}

type chatResponse struct {
	Choices []struct {
		Message Message `json:"message"`
	} `json:"choices"`
	Error *struct {
		Message string `json:"message"`
	} `json:"error,omitempty"`
}

func NewDeepSeek(baseURL, apiKey, model string, temperature float64, client *http.Client) (*Client, error) {
	return newDeepSeek(baseURL, apiKey, model, temperature, client, DefaultTrustedBaseURLs())
}

// NewDeepSeekWithTrustedOrigins is NewDeepSeek with an explicit base-URL
// allowlist. It exists for tests that point at an httptest server; production
// code must call NewDeepSeek so the default allowlist stays in force.
func NewDeepSeekWithTrustedOrigins(baseURL, apiKey, model string, temperature float64, client *http.Client, trustedOrigins []string) (*Client, error) {
	return newDeepSeek(baseURL, apiKey, model, temperature, client, trustedOrigins)
}

func newDeepSeek(baseURL, apiKey, model string, temperature float64, client *http.Client, trustedOrigins []string) (*Client, error) {
	if strings.TrimSpace(apiKey) == "" {
		return nil, fmt.Errorf("DEEPSEEK_API_KEY is required")
	}
	if temperature < 0 || temperature > 2 {
		return nil, fmt.Errorf("temperature must be between 0 and 2")
	}
	trustedBaseURL, err := normalizeTrustedBaseURL(baseURL, trustedOrigins)
	if err != nil {
		return nil, err
	}
	if client == nil {
		client = http.DefaultClient
	}
	return &Client{
		baseURL: trustedBaseURL, apiKey: apiKey, model: model, temperature: temperature, http: client,
	}, nil
}

func (c *Client) CompleteJSON(ctx context.Context, messages []Message) (string, error) {
	return c.CompleteJSONWithTemperature(ctx, messages, c.temperature)
}

// CompleteJSONWithTemperature behaves like CompleteJSON but uses the given
// temperature for this single request instead of the client's configured value.
func (c *Client) CompleteJSONWithTemperature(ctx context.Context, messages []Message, temperature float64) (string, error) {
	request := chatRequest{
		Model:    c.model,
		Messages: messages,
		Thinking: struct {
			Type string `json:"type"`
		}{Type: "disabled"},
		Temperature: temperature,
	}
	request.ResponseFormat.Type = "json_object"
	body, err := json.Marshal(request)
	if err != nil {
		return "", fmt.Errorf("marshal DeepSeek request: %w", err)
	}
	httpRequest, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+"/chat/completions", bytes.NewReader(body))
	if err != nil {
		return "", fmt.Errorf("create DeepSeek request: %w", err)
	}
	httpRequest.Header.Set("Authorization", "Bearer "+c.apiKey)
	httpRequest.Header.Set("Content-Type", "application/json")
	response, err := c.http.Do(httpRequest)
	if err != nil {
		return "", fmt.Errorf("request DeepSeek completion: %w", err)
	}
	defer response.Body.Close()
	responseBody, err := io.ReadAll(io.LimitReader(response.Body, 1<<20))
	if err != nil {
		return "", fmt.Errorf("read DeepSeek response: %w", err)
	}
	var parsed chatResponse
	if err := json.Unmarshal(responseBody, &parsed); err != nil {
		return "", fmt.Errorf("parse DeepSeek response: %w", err)
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		if parsed.Error != nil {
			return "", fmt.Errorf("DeepSeek returned HTTP %d: %s", response.StatusCode, parsed.Error.Message)
		}
		return "", fmt.Errorf("DeepSeek returned HTTP %d", response.StatusCode)
	}
	if parsed.Error != nil {
		return "", fmt.Errorf("DeepSeek error: %s", parsed.Error.Message)
	}
	if len(parsed.Choices) != 1 || strings.TrimSpace(parsed.Choices[0].Message.Content) == "" {
		return "", fmt.Errorf("DeepSeek returned no completion")
	}
	return parsed.Choices[0].Message.Content, nil
}
