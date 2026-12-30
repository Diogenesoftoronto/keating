/**
 * Titles of the standards that code refers to most, as their publishers give
 * them. "RFC 9110" says nothing to someone who has not met it, and a story has
 * no network to look it up with. A standard that is not here is shown by its
 * number. Taken in December 2026 from the RFC index, peps.python.org, the ECMA
 * list, the Unicode reports and spec.whatwg.org.
 */
const table = (lines: string): ReadonlyMap<string, string> => new Map(lines.split("\n").map((line) => { const at = line.indexOf(" "); return [line.slice(0, at), line.slice(at + 1)]; }));

export const STANDARD_TITLES: Readonly<Record<"rfc" | "pep" | "ecma" | "unicode" | "whatwg", ReadonlyMap<string, string>>> = {
  rfc: table(`768 User Datagram Protocol
791 Internet Protocol
792 Internet Control Message Protocol
793 Transmission Control Protocol
821 Simple Mail Transfer Protocol
822 STANDARD FOR THE FORMAT OF ARPA INTERNET TEXT MESSAGES
854 Telnet Protocol Specification
959 File Transfer Protocol
1034 Domain names - concepts and facilities
1035 Domain names - implementation and specification
1123 Requirements for Internet Hosts - Application and Support
1321 The MD5 Message-Digest Algorithm
1459 Internet Relay Chat Protocol
1738 Uniform Resource Locators (URL)
1808 Relative Uniform Resource Locators
1918 Address Allocation for Private Internets
1945 Hypertext Transfer Protocol -- HTTP/1.0
1950 ZLIB Compressed Data Format Specification version 3.3
1951 DEFLATE Compressed Data Format Specification version 1.3
1952 GZIP file format specification version 4.3
2045 Multipurpose Internet Mail Extensions (MIME) Part One: Format of Internet Message Bodies
2046 Multipurpose Internet Mail Extensions (MIME) Part Two: Media Types
2047 MIME (Multipurpose Internet Mail Extensions) Part Three: Message Header Extensions for Non-ASCII Text
2068 Hypertext Transfer Protocol -- HTTP/1.1
2104 HMAC: Keyed-Hashing for Message Authentication
2109 HTTP State Management Mechanism
2119 Key words for use in RFCs to Indicate Requirement Levels
2131 Dynamic Host Configuration Protocol
2183 Communicating Presentation Information in Internet Messages: The Content-Disposition Header Field
2231 MIME Parameter Value and Encoded Word Extensions: Character Sets, Languages, and Continuations
2246 The TLS Protocol Version 1.0
2388 Returning Values from Forms: multipart/form-data
2396 Uniform Resource Identifiers (URI): Generic Syntax
2397 The "data" URL scheme
2616 Hypertext Transfer Protocol -- HTTP/1.1
2617 HTTP Authentication: Basic and Digest Access Authentication
2782 A DNS RR for specifying the location of services (DNS SRV)
2812 Internet Relay Chat: Client Protocol
2818 HTTP Over TLS
2822 Internet Message Format
2898 PKCS #5: Password-Based Cryptography Specification Version 2.0
2965 HTTP State Management Mechanism
2986 PKCS #10: Certification Request Syntax Specification Version 1.7
3164 The BSD Syslog Protocol
3174 US Secure Hash Algorithm 1 (SHA1)
3261 SIP: Session Initiation Protocol
3339 Date and Time on the Internet: Timestamps
3447 Public-Key Cryptography Standards (PKCS) #1: RSA Cryptography Specifications Version 2.1
3454 Preparation of Internationalized Strings ("stringprep")
3490 Internationalizing Domain Names in Applications (IDNA)
3492 Punycode: A Bootstring encoding of Unicode for Internationalized Domain Names in Applications (IDNA)
3501 INTERNET MESSAGE ACCESS PROTOCOL - VERSION 4rev1
3548 The Base16, Base32, and Base64 Data Encodings
3550 RTP: A Transport Protocol for Real-Time Applications
3629 UTF-8, a transformation format of ISO 10646
3720 Internet Small Computer Systems Interface (iSCSI)
3986 Uniform Resource Identifier (URI): Generic Syntax
3987 Internationalized Resource Identifiers (IRIs)
4122 A Universally Unique IDentifier (UUID) URN Namespace
4180 Common Format and MIME Type for Comma-Separated Values (CSV) Files
4226 HOTP: An HMAC-Based One-Time Password Algorithm
4251 The Secure Shell (SSH) Protocol Architecture
4252 The Secure Shell (SSH) Authentication Protocol
4253 The Secure Shell (SSH) Transport Layer Protocol
4254 The Secure Shell (SSH) Connection Protocol
4287 The Atom Syndication Format
4291 IP Version 6 Addressing Architecture
4493 The AES-CMAC Algorithm
4511 Lightweight Directory Access Protocol (LDAP): The Protocol
4627 The application/json Media Type for JavaScript Object Notation (JSON)
4648 The Base16, Base32, and Base64 Data Encodings
4880 OpenPGP Message Format
5116 An Interface and Algorithms for Authenticated Encryption
5234 Augmented BNF for Syntax Specifications: ABNF
5245 Interactive Connectivity Establishment (ICE): A Protocol for Network Address Translator (NAT) Traversal for Offer/Answer Protocols
5246 The Transport Layer Security (TLS) Protocol Version 1.2
5280 Internet X.509 Public Key Infrastructure Certificate and Certificate Revocation List (CRL) Profile
5321 Simple Mail Transfer Protocol
5322 Internet Message Format
5389 Session Traversal Utilities for NAT (STUN)
5424 The Syslog Protocol
5545 Internet Calendaring and Scheduling Core Object Specification (iCalendar)
5646 Tags for Identifying Languages
5652 Cryptographic Message Syntax (CMS)
5785 Defining Well-Known Uniform Resource Identifiers (URIs)
5789 PATCH Method for HTTP
5802 Salted Challenge Response Authentication Mechanism (SCRAM) SASL and GSS-API Mechanisms
5849 The OAuth 1.0 Protocol
5861 HTTP Cache-Control Extensions for Stale Content
5869 HMAC-based Extract-and-Expand Key Derivation Function (HKDF)
5890 Internationalized Domain Names for Applications (IDNA): Definitions and Document Framework
5891 Internationalized Domain Names in Applications (IDNA): Protocol
5905 Network Time Protocol Version 4: Protocol and Algorithms Specification
5952 A Recommendation for IPv6 Address Text Representation
5987 Character Set and Language Encoding for Hypertext Transfer Protocol (HTTP) Header Field Parameters
5988 Web Linking
6052 IPv6 Addressing of IPv4/IPv6 Translators
6066 Transport Layer Security (TLS) Extensions: Extension Definitions
6125 Representation and Verification of Domain-Based Application Service Identity within Internet Public Key Infrastructure Using X.509 (PKIX) Certificates in the Context of Transport Layer Security (TLS)
6234 US Secure Hash Algorithms (SHA and SHA-based HMAC and HKDF)
6238 TOTP: Time-Based One-Time Password Algorithm
6265 HTTP State Management Mechanism
6266 Use of the Content-Disposition Header Field in the Hypertext Transfer Protocol (HTTP)
6376 DomainKeys Identified Mail (DKIM) Signatures
6455 The WebSocket Protocol
6532 Internationalized Email Headers
6570 URI Template
6585 Additional HTTP Status Codes
6648 Deprecating the "X-" Prefix and Similar Constructs in Application Protocols
6716 Definition of the Opus Audio Codec
6749 The OAuth 2.0 Authorization Framework
6750 The OAuth 2.0 Authorization Framework: Bearer Token Usage
6762 Multicast DNS
6763 DNS-Based Service Discovery
6797 HTTP Strict Transport Security (HSTS)
6901 JavaScript Object Notation (JSON) Pointer
6902 JavaScript Object Notation (JSON) Patch
6960 X.509 Internet Public Key Infrastructure Online Certificate Status Protocol - OCSP
6979 Deterministic Usage of the Digital Signature Algorithm (DSA) and Elliptic Curve Digital Signature Algorithm (ECDSA)
7009 OAuth 2.0 Token Revocation
7049 Concise Binary Object Representation (CBOR)
7159 The JavaScript Object Notation (JSON) Data Interchange Format
7230 Hypertext Transfer Protocol (HTTP/1.1): Message Syntax and Routing
7231 Hypertext Transfer Protocol (HTTP/1.1): Semantics and Content
7232 Hypertext Transfer Protocol (HTTP/1.1): Conditional Requests
7233 Hypertext Transfer Protocol (HTTP/1.1): Range Requests
7234 Hypertext Transfer Protocol (HTTP/1.1): Caching
7235 Hypertext Transfer Protocol (HTTP/1.1): Authentication
7239 Forwarded HTTP Extension
7301 Transport Layer Security (TLS) Application-Layer Protocol Negotiation Extension
7396 JSON Merge Patch
7515 JSON Web Signature (JWS)
7516 JSON Web Encryption (JWE)
7517 JSON Web Key (JWK)
7518 JSON Web Algorithms (JWA)
7519 JSON Web Token (JWT)
7540 Hypertext Transfer Protocol Version 2 (HTTP/2)
7541 HPACK: Header Compression for HTTP/2
7578 Returning Values from Forms: multipart/form-data
7591 OAuth 2.0 Dynamic Client Registration Protocol
7616 HTTP Digest Access Authentication
7617 The 'Basic' HTTP Authentication Scheme
7636 Proof Key for Code Exchange by OAuth Public Clients
7638 JSON Web Key (JWK) Thumbprint
7662 OAuth 2.0 Token Introspection
7692 Compression Extensions for WebSocket
7693 The BLAKE2 Cryptographic Hash and Message Authentication Code (MAC)
7748 Elliptic Curves for Security
7807 Problem Details for HTTP APIs
7838 HTTP Alternative Services
7914 The scrypt Password-Based Key Derivation Function
7932 Brotli Compressed Data Format
7946 The GeoJSON Format
8017 PKCS #1: RSA Cryptography Specifications Version 2.2
8018 PKCS #5: Password-Based Cryptography Specification Version 2.1
8032 Edwards-Curve Digital Signature Algorithm (EdDSA)
8089 The "file" URI Scheme
8126 Guidelines for Writing an IANA Considerations Section in RFCs
8174 Ambiguity of Uppercase vs Lowercase in RFC 2119 Key Words
8216 HTTP Live Streaming
8246 HTTP Immutable Responses
8252 OAuth 2.0 for Native Apps
8259 The JavaScript Object Notation (JSON) Data Interchange Format
8288 Web Linking
8297 An HTTP Status Code for Indicating Hints
8414 OAuth 2.0 Authorization Server Metadata
8439 ChaCha20 and Poly1305 for IETF Protocols
8441 Bootstrapping WebSockets with HTTP/2
8445 Interactive Connectivity Establishment (ICE): A Protocol for Network Address Translator (NAT) Traversal
8446 The Transport Layer Security (TLS) Protocol Version 1.3
8478 Zstandard Compression and the application/zstd Media Type
8484 DNS Queries over HTTPS (DoH)
8555 Automatic Certificate Management Environment (ACME)
8610 Concise Data Definition Language (CDDL): A Notational Convention to Express Concise Binary Object Representation (CBOR) and JSON Data Structures
8615 Well-Known Uniform Resource Identifiers (URIs)
8628 OAuth 2.0 Device Authorization Grant
8707 Resource Indicators for OAuth 2.0
8725 JSON Web Token Best Current Practices
8785 JSON Canonicalization Scheme (JCS)
8878 Zstandard Compression and the 'application/zstd' Media Type
8941 Structured Field Values for HTTP
8949 Concise Binary Object Representation (CBOR)
9000 QUIC: A UDP-Based Multiplexed and Secure Transport
9001 Using TLS to Secure QUIC
9002 QUIC Loss Detection and Congestion Control
9051 Internet Message Access Protocol (IMAP) - Version 4rev2
9052 CBOR Object Signing and Encryption (COSE): Structures and Process
9106 Argon2 Memory-Hard Function for Password Hashing and Proof-of-Work Applications
9110 HTTP Semantics
9111 HTTP Caching
9112 HTTP/1.1
9113 HTTP/2
9114 HTTP/3
9180 Hybrid Public Key Encryption
9204 QPACK: Field Compression for HTTP/3
9207 OAuth 2.0 Authorization Server Issuer Identification
9218 Extensible Prioritization Scheme for HTTP
9293 Transmission Control Protocol (TCP)
9309 Robots Exclusion Protocol
9380 Hashing to Elliptic Curves
9396 OAuth 2.0 Rich Authorization Requests
9421 HTTP Message Signatures
9449 OAuth 2.0 Demonstrating Proof of Possession (DPoP)
9457 Problem Details for HTTP APIs
9460 Service Binding and Parameter Specification via the DNS (SVCB and HTTPS Resource Records)
9535 JSONPath: Query Expressions for JSON
9562 Universally Unique IDentifiers (UUIDs)
9580 OpenPGP
9651 Structured Field Values for HTTP
9728 OAuth 2.0 Protected Resource Metadata`),
  pep: table(`20 The Zen of Python
234 Iterators
249 Python Database API Specification v2.0
255 Simple Generators
257 Docstring Conventions
302 New Import Hooks
318 Decorators for Functions and Methods
328 Imports: Multi-Line and Absolute/Relative
333 Python Web Server Gateway Interface v1.0
338 Executing modules as scripts
342 Coroutines via Enhanced Generators
343 The "with" Statement
366 Main module explicit relative imports
380 Syntax for Delegating to a Subgenerator
384 Defining a Stable ABI
393 Flexible String Representation
397 Python launcher for Windows
405 Python Virtual Environments
412 Key-Sharing Dictionary
420 Implicit Namespace Packages
425 Compatibility Tags for Built Distributions
427 The Wheel Binary Package Format 1.0
435 Adding an Enum type to the Python standard library
440 Version Identification and Dependency Specification
442 Safe object finalization
443 Single-dispatch generic functions
446 Make newly created file descriptors non-inheritable
448 Additional Unpacking Generalizations
451 A ModuleSpec Type for the Import System
456 Secure and interchangeable hash algorithm
458 Secure PyPI downloads with signed repository metadata
465 A dedicated infix operator for matrix multiplication
475 Retry system calls failing with EINTR
479 Change StopIteration handling inside generators
480 Surviving a Compromise of PyPI: End-to-end signing of packages
484 Type Hints
487 Simpler customisation of class creation
489 Multi-phase extension module initialization
492 Coroutines with async and await syntax
495 Local Time Disambiguation
498 Literal String Interpolation
503 Simple Repository API
508 Dependency specification for Python Software Packages
515 Underscores in Numeric Literals
517 A build-system independent format for source trees
518 Specifying Minimum Build System Requirements for Python Projects
519 Adding a file system path protocol
523 Adding a frame evaluation API to CPython
525 Asynchronous Generators
526 Syntax for Variable Annotations
530 Asynchronous Comprehensions
538 Coercing the legacy C locale to a UTF-8 based locale
540 Add a new UTF-8 Mode
544 Protocols: Structural subtyping (static duck typing)
552 Deterministic pycs
557 Data Classes
560 Core support for typing module and generic types
561 Distributing and Packaging Type Information
562 Module __getattr__ and __dir__
563 Postponed Evaluation of Annotations
567 Context Variables
570 Python Positional-Only Parameters
572 Assignment Expressions
573 Module State Access from C Extension Methods
574 Pickle protocol 5 with out-of-band data
578 Python Runtime Audit Hooks
584 Add Union Operators To dict
585 Type Hinting Generics In Standard Collections
586 Literal Types
587 Python Initialization Configuration
589 TypedDict: Type Hints for Dictionaries with a Fixed Set of Keys
590 Vectorcall: a fast calling protocol for CPython
591 Adding a final qualifier to typing
593 Flexible function and variable annotations
594 Removing dead batteries from the standard library
600 Future 'manylinux' Platform Tags for Portable Linux Built Distributions
604 Allow writing union types as \`X | Y\`
610 Recording the Direct URL Origin of installed distributions
612 Parameter Specification Variables
615 Support for the IANA Time Zone Database in the Standard Library
616 String methods to remove prefixes and suffixes
617 New PEG parser for CPython
621 Storing project metadata in pyproject.toml
632 Deprecate distutils module
634 Structural Pattern Matching: Specification
635 Structural Pattern Matching: Motivation and Rationale
639 Improving License Clarity with Better Package Metadata
646 Variadic Generics
647 User-Defined Type Guards
649 Deferred Evaluation Of Annotations Using Descriptors
654 Exception Groups and except*
655 Marking individual TypedDict items as required or potentially-missing
656 Platform Tag for Linux Distributions Using Musl
657 Include Fine Grained Error Locations in Tracebacks
658 Serve Distribution Metadata in the Simple Repository API
659 Specializing Adaptive Interpreter
660 Editable installs for pyproject.toml based builds (wheel based)
661 Sentinel Values
668 Marking Python base environments as “externally managed”
669 Low Impact Monitoring for CPython
673 Self Type
675 Arbitrary Literal String Type
680 tomllib: Support for Parsing TOML in the Standard Library
681 Data Class Transforms
683 Immortal Objects, Using a Fixed Refcount
684 A Per-Interpreter GIL
686 Make UTF-8 mode default
688 Making the buffer protocol accessible in Python
689 Unstable C API tier
691 JSON-based Simple API for Python Package Indexes
692 Using TypedDict for more precise **kwargs typing
695 Type Parameter Syntax
696 Type Defaults for Type Parameters
698 Override Decorator for Static Typing
701 Syntactic formalization of f-strings
702 Marking deprecations using the type system
703 Making the Global Interpreter Lock Optional in CPython
705 TypedDict: Read-only items
706 Filter for tarfile.extractall
709 Inlined comprehensions
723 Inline script metadata
728 TypedDict with Typed Extra Items
730 Adding iOS as a supported platform
734 Multiple Interpreters in the Stdlib
735 Dependency Groups in pyproject.toml
738 Adding Android as a supported platform
740 Index support for digital attestations
742 Narrowing types with TypeIs
744 JIT Compilation
749 Implementing PEP 649
750 Template Strings
751 A file format to record Python dependencies for installation reproducibility
768 Safe external debugger interface for CPython
779 Criteria for supported status for free-threaded Python
784 Adding Zstandard to the standard library
3101 Advanced String Formatting
3102 Keyword-Only Arguments
3104 Access to Names in Outer Scopes
3107 Function Annotations
3115 Metaclasses in Python 3000
3118 Revising the buffer protocol
3119 Introducing Abstract Base Classes
3120 Using UTF-8 as the default source encoding
3123 Making PyObject_HEAD conform to standard C
3131 Supporting Non-ASCII Identifiers
3132 Extended Iterable Unpacking
3134 Exception Chaining and Embedded Tracebacks
3135 New Super
3141 A Type Hierarchy for Numbers
3143 Standard daemon process library
3147 PYC Repository Directories
3148 futures - execute computations asynchronously
3149 ABI version tagged .so files
3154 Pickle protocol version 4
3155 Qualified name for classes and functions
3156 Asynchronous IO Support Rebooted: the "asyncio" Module
3333 Python Web Server Gateway Interface v1.0.1`),
  ecma: table(`43 8-bit coded character set structure and rules
48 Control functions for coded character sets
119 Volume and file structure of CD-ROM for information interchange
262 ECMAScript language specification
334 C# language specification
335 Common Language Infrastructure (CLI)
376 Office Open XML file formats
402 ECMAScript internationalization API specification
404 The JSON data interchange syntax
408 Dart programming language specification
424 CycloneDX Bill of materials specification
426 Source map format specification
427 Package-URL (PURL) specification`),
  unicode: table(`9 Unicode Bidirectional Algorithm
10 Unicode Collation Algorithm
11 East Asian Width
14 Unicode Line Breaking Algorithm
15 Unicode Normalization Forms
18 Unicode Regular Expressions
24 Unicode Script Property
29 Unicode Text Segmentation
31 Unicode Identifiers and Syntax
35 Unicode Locale Data Markup Language (LDML)
36 Unicode Security Considerations
39 Unicode Security Mechanisms
44 Unicode Character Database
46 Unicode IDNA Compatibility Processing
50 Unicode Vertical Text Layout
51 Unicode Emoji`),
  whatwg: table(`compat Compatibility Standard
compression Compression Standard
console Console Standard
cookiestore Cookie Store API Standard
dom DOM Standard
encoding Encoding Standard
fetch Fetch Standard
fs File System Standard
fullscreen Fullscreen API Standard
html HTML Standard
infra Infra Standard
mimesniff MIME Sniffing Standard
notifications Notifications API Standard
quirks Quirks Mode Standard
storage Storage Standard
streams Streams Standard
testutils Test Utils Standard
url URL Standard
urlpattern URL Pattern Standard
webidl Web IDL Standard
websockets WebSockets Standard
xhr XMLHttpRequest Standard`),
};
